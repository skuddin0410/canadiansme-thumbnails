// POST /api/render  { prompt, photo?: dataURL }  -> 202 { id }
// Starts an AI image render of a full thumbnail (background + guest + headline) in the background.
// Poll GET /api/render-result?id=... . Uses OPENAI_API_KEY (or Netlify AI Gateway credentials).
import type { Config } from "@netlify/functions"
import { getStore } from "@netlify/blobs"
import { unstash } from "../lib/stash.mts"
import { userFrom, unauthorized } from "../lib/auth.mts"

export default async (req: Request) => {
  if (!userFrom(req)) return
  const store = getStore("renders")
  let body: any = {}
  try { body = await req.json() } catch {}
  const id = String(body.id || "")
  if (!/^[a-z0-9-]{8,64}$/i.test(id)) return
  const prompt = String(body.prompt || "").slice(0, 30000)
  body.photo = await unstash(body.photo)
  if (Array.isArray(body.refs)) body.refs = await Promise.all(body.refs.slice(0, 4).map(unstash))
  const m = String(body.photo || "").match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/)
  // extra reference images the user attached in the AI edit chat (style / content references)
  const refs = (Array.isArray(body.refs) ? body.refs : []).slice(0, 4).map((d: any) => String(d).match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/)).filter(Boolean) as RegExpMatchArray[]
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
        if (r.ok && b64) { await store.set(id, JSON.stringify({ status: "done", image: "data:image/png;base64," + b64, model: mdl })); return }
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
        if (r.ok && d?.data) { await store.set(id, JSON.stringify({ status: "done", image: `data:${d.mimeType || d.mime_type || "image/png"};base64,${d.data}`, model: mdl, note: errors.join(" | ") })); return }
        lastMsg = j?.error?.message || (r.ok ? "Gemini returned no image (it may have refused the prompt)" : `Gemini ${r.status}`)
        if (r.status === 404 || /not found|not supported|not available|plan/i.test(lastMsg)) continue
        break
      }
      errors.push("Gemini: " + lastMsg)
    } catch (e: any) { errors.push("Gemini: " + String(e?.message || e)) }
  }
  if (!process.env.OPENAI_API_KEY && !process.env.GEMINI_API_KEY) errors.push("Add OPENAI_API_KEY or GEMINI_API_KEY in Netlify.")
  await store.set(id, JSON.stringify({ status: "error", error: errors.join("  |  ") }))
}

export const config: Config = { path: "/api/render", method: "POST", background: true }
