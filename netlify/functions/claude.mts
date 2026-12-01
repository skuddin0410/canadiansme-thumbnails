// POST /api/claude  { prompt: string, images?: string[] (data URLs), tier?: "quick"|"default" }
// -> { text, json } . Uses Netlify AI Gateway credentials when available, or ANTHROPIC_API_KEY.
import type { Config } from "@netlify/functions"

export default async (req: Request) => {
  let body: any
  try { body = await req.json() } catch { return Response.json({ error: "Body must be JSON" }, { status: 400 }) }
  const prompt = String(body?.prompt || "")
  if (!prompt) return Response.json({ error: "Missing prompt" }, { status: 400 })
  if (!Netlify.env.get("ANTHROPIC_API_KEY") && !process.env.ANTHROPIC_API_KEY)
    return Response.json({ error: "No Claude access: deploy to production once on a credit-based Netlify plan (AI Gateway) or set ANTHROPIC_API_KEY." }, { status: 501 })
  const content: any[] = []
  for (const d of (body.images || []).slice(0, 2)) {
    const m = String(d).match(/^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/)
    if (m) content.push({ type: "image", source: { type: "base64", media_type: m[1], data: m[2] } })
  }
  content.push({ type: "text", text: prompt })
  const model = Netlify.env.get("CLAUDE_MODEL") || (body.tier === "quick" ? "claude-haiku-5-5" : "claude-sonnet-5-5")
  try {
    const base = (process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com").replace(/\/$/, "")
    const r = await fetch(base + "/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": String(process.env.ANTHROPIC_API_KEY), "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model, max_tokens: 4000, messages: [{ role: "user", content }] }) })
    const msg: any = await r.json()
    if (!r.ok) { const err: any = new Error(msg?.error?.message || `Claude API ${r.status}`); err.status = r.status; throw err }
    const text = (msg.content || []).map((c: any) => (c.type === "text" ? c.text : "")).join("")
    let json: any = null
    const s = text.indexOf("{"), e = text.lastIndexOf("}")
    if (s >= 0 && e > s) { try { json = JSON.parse(text.slice(s, e + 1)) } catch {} }
    return Response.json({ text, json, model })
  } catch (e: any) {
    return Response.json({ error: String(e?.message || e) }, { status: e?.status === 429 ? 429 : 502 })
  }
}

export const config: Config = { path: "/api/claude", method: "POST" }
