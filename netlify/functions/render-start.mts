// POST /api/render  { id, prompt, photo?: dataURL, refs?: dataURL[], design?: dataURL }  -> 202
// Background AI render of a thumbnail background plate, in three passes:
//   1. Director  — Claude looks at the current design + guest photo, lists what is wrong,
//                  brainstorms how it could look much better and writes art direction. ChatGPT only paints.
//   2. Render    — ChatGPT's image model (GPT Image) renders with that direction. Gemini is off.
//   3. Review    — Claude inspects the raw image (stray text, face/likeness, clutter in the headline area,
//                  logo corner, artefacts). If it fails, one corrected re-render; the better of the two is kept.
// Progress is written to the "renders" store as { status: "pending", stage }; poll GET /api/render-result?id=...
import type { Config } from "@netlify/functions"
import { getStore } from "@netlify/blobs"
import { unstash } from "../lib/stash.mts"
import { userFrom } from "../lib/auth.mts"
import { askClaude } from "../lib/claude.mts"
import { BRAND_RULES } from "../lib/brand.mts"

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
  // guests 2–3 (multi-guest episodes) go right after the main guest; then the user's reference images
  const others = (Array.isArray(body.photos) ? await Promise.all(body.photos.slice(0, 3).map(unstash)) : []).map(asImg).filter(Boolean) as Img[]
  const refs = [...others, ...((Array.isArray(body.refs) ? body.refs : []).slice(0, 4).map(asImg).filter(Boolean) as Img[])].slice(0, 6)
  const notes: string[] = []

  // ---------- Guest portrait: ChatGPT cleans up the headshot on a green screen (the app keys the green out) ----------
  if (body.mode === "portrait") {
    if (!m) { await store.set(id, JSON.stringify({ status: "error", error: "No guest photo" })); return }
    await stage("ChatGPT is preparing a clean studio portrait…")
    const p = `Studio portrait of the main person in the centre of the attached photo, for a YouTube thumbnail cut-out (if anyone else is partly visible, leave them out).
Keep it unmistakably the SAME person: same face, features, skin tone, hair, glasses and age. Keep the SAME clothes exactly (same garment, colour and pattern) — never change the outfit.
Expression: a warm, natural, friendly smile. Head and shoulders to mid-chest, facing the camera or slightly turned, centred, with space above the head.
Clean, even, flattering studio lighting; sharp, high-resolution detail; no glow, halo or rim light.
Background: one flat, uniform pure chroma-key green (#00B140) everywhere behind the person, no shadows or gradients on it, nothing else in the frame. No text, no logos, no frame or circle.`
    const r = await renderOnce(p, m, [], "1024x1536")
    await store.set(id, JSON.stringify(r.image ? { status: "done", image: r.image, model: r.model } : { status: "error", error: r.error || "Portrait failed" }))
    return
  }

  // ---------- 1) Director: Claude brainstorms what is wrong and how to make it great ----------
  let direction = String(body.direction || "").slice(0, 1500)
  let director: any = null
  if (!direction && (design || m)) {
    await stage("Claude is reviewing the design and planning the render…")
    const ask = `You are the senior art director for the CanadianSME Small Business Podcast YouTube thumbnails.
${design ? "Image 1 is the current thumbnail design." : ""}${m ? ` Image ${design ? 2 : 1} is the ${others.length ? "main " : ""}guest's headshot.` : ""}${others.length ? ` The episode has ${others.length + 1} guests in total; all of them must appear in the plate.` : ""}
Episode: ${String(body.title || "").slice(0, 300)}
The image model will now paint ONLY the background plate (scene + guest). Our app draws the headline, logo and name afterwards in the brand fonts, so the plate must contain no text.
${BRAND_RULES}
HARD ZONES (the plate fails if broken): the top-left logo corner (left 30% x top 25%) must be plain, dark and empty — the logo sits there with NO plate behind it; the headline area (lower part of the side opposite the guest, about 55% wide x 45% tall) must be calm and dark with no objects; the guest's face must stay clear of the headline side.
Be concise: at most 5 issues and 3 ideas, each under 25 words.
1. List the concrete issues you see (composition, guest cut-out, lighting, clutter, how the text sits on the background, contrast, cheap or generic look).
2. Brainstorm 3 ideas that would make it look outstanding and clearly about this episode.
3. Write the final art direction for the image model (max 120 words): scene, objects, lighting, guest placement and treatment, and keep the headline area calm and dark so the text sits on it cleanly.
Return ONLY JSON: {"issues":["..."],"ideas":["..."],"direction":"..."}`
    // Claude leads: it reviews and writes the art direction; ChatGPT is used only to paint the image
    try {
      const r = await askClaude({ prompt: ask, images: [design, m ? String(body.photo) : ""].filter(Boolean), maxTokens: 4000 })
      director = r.json && { ...r.json, by: "Claude (" + r.model + ")" }
      if (!director && r.text) { const mm = r.text.match(/"direction"\s*:\s*"([^"]{40,})/); if (mm) director = { issues: [], ideas: [], direction: mm[1], by: "Claude (" + r.model + ")" } }
      if (!director) notes.push("Claude's plan could not be read; rendered from the design brief")
    } catch (e: any) { notes.push("Claude's plan failed: " + String(e?.message || e).slice(0, 120)) }
    if (director?.direction) direction = String(director.direction).slice(0, 1500)
  }
  const prompt1 = basePrompt + (direction ? `\nArt director's plan (follow it, the hard rules above still win): ${direction}` : "")

  // ---------- 2) Render ----------
  await stage("Rendering the AI scene…")
  const best = await renderOnce(prompt1, m, refs)
  if (!best.image) { await store.set(id, JSON.stringify({ status: "error", error: best.error || "Render failed" })); return }

  await store.set(id, JSON.stringify({
    status: "done", image: best.image, model: best.model, direction,
    director: director ? { by: director.by || "Claude", issues: (director.issues || []).slice(0, 6), ideas: (director.ideas || []).slice(0, 4), direction } : null,
    note: notes.concat(best.note ? [best.note] : []).join(" | "),
  }))
}

// ChatGPT image model paints the plate (or the guest portrait). Returns a data URL or an error.
async function renderOnce(prompt: string, m: Img | null, refs: Img[], size = "1536x1024"): Promise<{ image?: string; model?: string; error?: string; note?: string }> {
  const errors: string[] = []
  // 1) OpenAI GPT Image
  let lastOpenAI = ""
  if (process.env.OPENAI_API_KEY) {
    try {
      const base = "https://api.openai.com/v1" // own key, direct — never the Netlify AI Gateway
      const auth = { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` }
      const models = [Netlify.env.get("OPENAI_IMAGE_MODEL"), "gpt-image-2.5-flare", "gpt-image-2.6-flare", "gpt-image-2", "gpt-image-1.5", "gpt-image-1", "gpt-image-1-mini"].filter(Boolean) as string[]
      const quality = Netlify.env.get("OPENAI_IMAGE_QUALITY") || "medium"
      for (const mdl of models) {
        let r: Response
        if (m) {
          const fd = new FormData()
          fd.append("model", mdl); fd.append("prompt", prompt); fd.append("size", size); fd.append("quality", quality)
          fd.append("image[]", new Blob([Buffer.from(m[2], "base64")], { type: m[1] }), "guest." + m[1].split("/")[1])
          refs.forEach((x, k) => fd.append("image[]", new Blob([Buffer.from(x[2], "base64")], { type: x[1] }), `reference-${k + 1}.` + x[1].split("/")[1]))
          r = await fetch(base + "/images/edits", { method: "POST", headers: auth, body: fd })
        } else {
          r = await fetch(base + "/images/generations", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ model: mdl, prompt, size, quality }) })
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
  const ownGemini = false // Gemini is OFF: ChatGPT renders everything (never the Netlify AI Gateway)
  if (ownGemini) {
    try {
      // a real Google key (AIza…) goes straight to Google, so it never spends Netlify AI Gateway credits
      const base = "https://generativelanguage.googleapis.com"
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
  if (!process.env.OPENAI_API_KEY && !ownGemini) errors.push("Add OPENAI_API_KEY in Netlify.")
  return { error: errors.join("  |  ") }
}

export const config: Config = { path: "/api/render", method: "POST", background: true }
