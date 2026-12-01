// POST /api/render  { id, prompt, photo?: dataURL, refs?: dataURL[], design?: dataURL }  -> 202
// Background AI render of a thumbnail background plate, in three passes:
//   1. Director  — ChatGPT (OpenAI vision) looks at the current design + guest photo, lists what is wrong,
//                  brainstorms how it could look much better and writes art direction (Claude if OpenAI is unavailable).
//   2. Render    — the image model (OpenAI GPT Image, Gemini fallback) renders with that direction.
//   3. Review    — Claude inspects the raw image (stray text, face/likeness, clutter in the headline area,
//                  logo corner, artefacts). If it fails, one corrected re-render; the better of the two is kept.
// Progress is written to the "renders" store as { status: "pending", stage }; poll GET /api/render-result?id=...
import type { Config } from "@netlify/functions"
import { getStore } from "@netlify/blobs"
import { unstash } from "../lib/stash.mts"
import { userFrom } from "../lib/auth.mts"
import { askClaude } from "../lib/claude.mts"

type Img = RegExpMatchArray
const asImg = (d: any) => String(d || "").match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/) as Img | null

export default async (req: Request) => {
  if (!userFrom(req)) return
  const store = getStore("renders")
  let body: any = {}
  try { body = await req.json() } catch {}
  const id = String(body.id || "")
  if (!/^[a-z0-9-]{8,64}$/i.test(id)) return
  const stage = (s: string) => store.set(id, JSON.stringify({ status: "pending", stage: s })).catch(() => {})
  const basePrompt = String(body.prompt || "").slice(0, 30000)
  body.photo = await unstash(body.photo)
  body.design = await unstash(body.design)
  if (Array.isArray(body.refs)) body.refs = await Promise.all(body.refs.slice(0, 4).map(unstash))
  const m = asImg(body.photo)
  const design = asImg(body.design) ? String(body.design) : ""
  const refs = (Array.isArray(body.refs) ? body.refs : []).slice(0, 4).map(asImg).filter(Boolean) as Img[]
  const notes: string[] = []

  // ---------- 1) Director: ChatGPT brainstorms what is wrong and how to make it great ----------
  let direction = ""
  let director: any = null
  if (design || m) {
    await stage("ChatGPT is reviewing the design and planning improvements…")
    const ask = `You are the senior art director for the CanadianSME Small Business Podcast YouTube thumbnails.
${design ? "Image 1 is the current thumbnail design." : ""}${m ? ` Image ${design ? 2 : 1} is the guest's headshot.` : ""}
Episode: ${String(body.title || "").slice(0, 300)}
The image model will now paint ONLY the background plate (scene + guest). Our app draws the headline, logo and name afterwards in the brand fonts, so the plate must contain no text.
Brand: dark navy/royal blue (#001A4D, #002364, #004FB8), cyan glow (#3FB8FF), small warm amber (#F6AA32) accents; Brand Red is never used in the scene; real, premium, editorial look — not cartoonish.
1. List the concrete issues you see (composition, guest cut-out, lighting, clutter, how the text sits on the background, contrast, cheap or generic look).
2. Brainstorm 3 ideas that would make it look outstanding and clearly about this episode.
3. Write the final art direction for the image model (max 120 words): scene, objects, lighting, guest placement and treatment, and keep the headline area calm and dark so the text sits on it cleanly.
Return ONLY JSON: {"issues":["..."],"ideas":["..."],"direction":"..."}`
    director = await openaiDirector(ask, [design, m ? String(body.photo) : ""].filter(Boolean))
    if (!director) {
      try { const r = await askClaude({ prompt: ask, images: [design, m ? String(body.photo) : ""].filter(Boolean), maxTokens: 1500 }); director = r.json && { ...r.json, by: "Claude (" + r.model + ")" } } catch {}
    }
    if (director?.direction) direction = String(director.direction).slice(0, 1500)
  }
  const prompt1 = basePrompt + (direction ? `\nArt director's plan (follow it, the hard rules above still win): ${direction}` : "")

  // ---------- 2) Render ----------
  await stage("Rendering the AI scene…")
  let best = await renderOnce(prompt1, m, refs)
  if (!best.image) { await store.set(id, JSON.stringify({ status: "error", error: best.error || "Render failed" })); return }

  // ---------- 3) Claude reviews the raw image; one corrected re-render if needed ----------
  await stage("Claude is checking the raw image for issues…")
  let review = await reviewImage(best.image, m ? String(body.photo) : "", basePrompt)
  let attempts = 1
  if (review && !review.pass && review.fix) {
    await stage("Fixing the issues Claude found and re-rendering…")
    const second = await renderOnce(prompt1 + `\nFix these problems from the previous attempt (must fix): ${review.fix}`, m, refs)
    attempts = 2
    if (second.image) {
      await stage("Claude is checking the corrected image…")
      const review2 = await reviewImage(second.image, m ? String(body.photo) : "", basePrompt)
      const s1 = Number(review?.score || 0), s2 = Number(review2?.score ?? 10)
      if (!review2 || review2.pass || s2 >= s1) { notes.push(`Fixed after review: ${(review.issues || []).slice(0, 3).join("; ")}`); best = second; review = review2 || review }
      else notes.push("Re-render was not better; kept the first version")
    }
  }
  if (review && review.pass) notes.push("Claude review: passed")
  else if (review?.issues?.length) notes.push("Remaining: " + review.issues.slice(0, 2).join("; "))

  await store.set(id, JSON.stringify({
    status: "done", image: best.image, model: best.model, attempts,
    director: director ? { by: director.by || "ChatGPT", issues: (director.issues || []).slice(0, 6), ideas: (director.ideas || []).slice(0, 4), direction } : null,
    review: review ? { pass: !!review.pass, score: review.score ?? null, issues: (review.issues || []).slice(0, 6) } : null,
    note: notes.concat(best.note ? [best.note] : []).join(" | "),
  }))
}

// ChatGPT (OpenAI vision) as art director. Returns parsed JSON or null.
async function openaiDirector(prompt: string, images: string[]): Promise<any> {
  if (!process.env.OPENAI_API_KEY) return null
  const base = (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "")
  const models = [Netlify.env.get("OPENAI_DIRECTOR_MODEL"), "gpt-5.5", "gpt-5.1", "gpt-5", "gpt-4.1", "gpt-4o"].filter(Boolean) as string[]
  const content: any[] = [{ type: "text", text: prompt }, ...images.filter(Boolean).map(u => ({ type: "image_url", image_url: { url: u } }))]
  for (const mdl of models) {
    try {
      const r = await fetch(base + "/chat/completions", { method: "POST", headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "content-type": "application/json" },
        body: JSON.stringify({ model: mdl, messages: [{ role: "user", content }], response_format: { type: "json_object" }, max_completion_tokens: 2000 }) })
      const j: any = await r.json().catch(() => ({}))
      if (!r.ok) { const msg = j?.error?.message || ""; if (r.status === 404 || /model|not found|does not exist|unsupported|not supported/i.test(msg)) continue; return null }
      const text = j?.choices?.[0]?.message?.content || ""
      const s = text.indexOf("{"), e = text.lastIndexOf("}")
      if (s >= 0 && e > s) { const out = JSON.parse(text.slice(s, e + 1)); out.by = "ChatGPT (" + mdl + ")"; return out }
      return null
    } catch { continue }
  }
  return null
}

// Claude checks the raw render. Returns { pass, score, issues, fix } or null if the check could not run.
async function reviewImage(image: string, guest: string, brief: string): Promise<any> {
  try {
    const r = await askClaude({
      images: [image, guest].filter(Boolean), maxTokens: 1200,
      prompt: `Image 1 is a raw AI-rendered BACKGROUND PLATE for a CanadianSME podcast YouTube thumbnail.${guest ? " Image 2 is the real guest photo." : ""}
Our app will draw the headline, logo and guest name on top afterwards, so the plate itself must be clean. Inspect it like a picky senior designer:
- ANY letters, words, numbers, fake text, logos, watermarks or UI writing? (must be none)
- Is the guest the same person as the photo (face, hair, skin tone, clothing)? Any distorted face, eyes, teeth, hands or extra limbs?
- Is the guest cleanly cut out and lit, on the side the brief asks for?
- Is the headline area (lower part of the side opposite the guest) calm and dark enough for white text, and the top-left logo corner plain?
- Any obvious artefacts, smearing, warped objects, or off-brand colours (bright red, garish palettes)?
Brief given to the image model:\n${brief.slice(0, 2500)}
Return ONLY JSON: {"pass": true|false, "score": 1-10, "issues": ["short issue", ...], "fix": "one paragraph of precise instructions for the image model to fix every issue (empty if pass)"}
Set pass=false if there is any text, a likeness problem, a distorted face/hands, or the headline area is cluttered.`,
    })
    return r.json || null
  } catch { return null }
}

async function renderOnce(prompt: string, m: Img | null, refs: Img[]): Promise<{ image?: string; model?: string; error?: string; note?: string }> {
  const errors: string[] = []
  // 1) OpenAI GPT Image
  let lastOpenAI = ""
  if (process.env.OPENAI_API_KEY) {
    try {
      const base = (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "")
      const auth = { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` }
      const models = [Netlify.env.get("OPENAI_IMAGE_MODEL"), "gpt-image-2.5-flare", "gpt-image-2.6-flare", "gpt-image-2", "gpt-image-1.5", "gpt-image-1", "gpt-image-1-mini"].filter(Boolean) as string[]
      const quality = Netlify.env.get("OPENAI_IMAGE_QUALITY") || "medium"
      for (const mdl of models) {
        let r: Response
        if (m) {
          const fd = new FormData()
          fd.append("model", mdl); fd.append("prompt", prompt); fd.append("size", "1536x1024"); fd.append("quality", quality)
          fd.append("image[]", new Blob([Buffer.from(m[2], "base64")], { type: m[1] }), "guest." + m[1].split("/")[1])
          refs.forEach((x, k) => fd.append("image[]", new Blob([Buffer.from(x[2], "base64")], { type: x[1] }), `reference-${k + 1}.` + x[1].split("/")[1]))
          r = await fetch(base + "/images/edits", { method: "POST", headers: auth, body: fd })
        } else {
          r = await fetch(base + "/images/generations", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ model: mdl, prompt, size: "1536x1024", quality }) })
        }
        const j: any = await r.json().catch(() => ({}))
        const b64 = j?.data?.[0]?.b64_json
        if (r.ok && b64) return { image: "data:image/png;base64," + b64, model: mdl }
        const msg = j?.error?.message || `OpenAI ${r.status}`
        if (/not available|not found|does not exist|unsupported|invalid model|not supported|plan/i.test(msg)) { lastOpenAI = `${mdl}: ${msg}`; continue }
        errors.push("OpenAI: " + msg); lastOpenAI = ""; break
      }
      if (lastOpenAI) errors.push("OpenAI: " + lastOpenAI)
    } catch (e: any) { errors.push("OpenAI: " + String(e?.message || e)) }
  }
  // 2) Google Gemini image ("Nano Banana")
  if (process.env.GEMINI_API_KEY) {
    try {
      // a real Google key (AIza…) goes straight to Google, so it never spends Netlify AI Gateway credits
      const base = (/^AIza/.test(String(process.env.GEMINI_API_KEY)) ? "https://generativelanguage.googleapis.com" : (process.env.GOOGLE_GEMINI_BASE_URL || "https://generativelanguage.googleapis.com")).replace(/\/$/, "")
      const models = [Netlify.env.get("GEMINI_IMAGE_MODEL"), "gemini-nano-banana-2.1", "gemini-3.1-flash-image", "gemini-3-pro-image", "gemini-3.1-flash-image-preview", "gemini-2.5-flash-image"].filter(Boolean) as string[]
      const parts: any[] = []
      if (m) parts.push({ inline_data: { mime_type: m[1], data: m[2] } })
      refs.forEach(x => parts.push({ inline_data: { mime_type: x[1], data: x[2] } }))
      parts.push({ text: prompt + "\nOutput a single 16:9 landscape image." })
      let lastMsg = ""
      for (const mdl of models) {
        const r = await fetch(`${base}/v1beta/models/${mdl}:generateContent`, { method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": String(process.env.GEMINI_API_KEY) },
          body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: "16:9" } } }) })
        const j: any = await r.json().catch(() => ({}))
        const img = (j?.candidates?.[0]?.content?.parts || []).find((p: any) => p.inlineData || p.inline_data)
        const d = img?.inlineData || img?.inline_data
        if (r.ok && d?.data) return { image: `data:${d.mimeType || d.mime_type || "image/png"};base64,${d.data}`, model: mdl, note: errors.join(" | ") }
        lastMsg = j?.error?.message || (r.ok ? "Gemini returned no image (it may have refused the prompt)" : `Gemini ${r.status}`)
        if (r.status === 404 || /not found|not supported|not available|plan/i.test(lastMsg)) continue
        break
      }
      errors.push("Gemini: " + lastMsg)
    } catch (e: any) { errors.push("Gemini: " + String(e?.message || e)) }
  }
  if (!process.env.OPENAI_API_KEY && !process.env.GEMINI_API_KEY) errors.push("Add OPENAI_API_KEY or GEMINI_API_KEY in Netlify.")
  return { error: errors.join("  |  ") }
}

export const config: Config = { path: "/api/render", method: "POST", background: true }
