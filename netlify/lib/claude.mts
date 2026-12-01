// Shared Claude call. Claude (Opus 5.5 by default) leads the whole pipeline: hooks, guest matching,
// scene direction for the image models and the AI edit chat.
export type Ask = { prompt: string; images?: string[]; files?: { name?: string; type?: string; data: string }[]; web?: boolean; maxTokens?: number; system?: string; model?: string }

export const MODEL = () => process.env.CLAUDE_MODEL || "claude-opus-5-5"

export async function askClaude(a: Ask): Promise<{ text: string; json: any; model: string }> {
  const key = process.env.ANTHROPIC_API_KEY
  if (!key) { const e: any = new Error("ANTHROPIC_API_KEY is not set"); e.status = 501; throw e }
  const content: any[] = []
  for (const d of (a.images || []).slice(0, 8)) {
    const m = String(d).match(/^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/)
    if (m) content.push({ type: "image", source: { type: "base64", media_type: m[1], data: m[2] } })
  }
  for (const f of (a.files || []).slice(0, 6)) {
    const d = String(f.data || "")
    const pdf = d.match(/^data:application\/pdf;base64,(.+)$/)
    const img = d.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/)
    if (pdf) content.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: pdf[1] }, title: f.name || "reference.pdf" })
    else if (img) content.push({ type: "image", source: { type: "base64", media_type: img[1], data: img[2] } })
    else content.push({ type: "text", text: `Reference file "${f.name || "file"}":\n${d.slice(0, 60000)}` })
  }
  content.push({ type: "text", text: a.prompt })
  const model = a.model || MODEL()
  const base = (process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com").replace(/\/$/, "")
  const call = async (withWeb: boolean) => {
    const body: any = { model, max_tokens: a.maxTokens || 4000, messages: [{ role: "user", content }] }
    if (a.system) body.system = a.system
    if (withWeb) body.tools = [{ type: "web_search_20250305", name: "web_search", max_uses: 3 }]
    const r = await fetch(base + "/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" }, body: JSON.stringify(body) })
    const msg: any = await r.json().catch(() => ({}))
    return { r, msg }
  }
  let { r, msg } = await call(!!a.web)
  if (!r.ok && a.web && r.status === 400) ({ r, msg } = await call(false)) // web search not enabled for this key: continue without it
  if (!r.ok) { const e: any = new Error(msg?.error?.message || `Claude API ${r.status}`); e.status = r.status; throw e }
  const text = (msg.content || []).map((c: any) => (c.type === "text" ? c.text : "")).join("")
  let json: any = null
  const s = text.indexOf("{"), e = text.lastIndexOf("}")
  if (s >= 0 && e > s) { try { json = JSON.parse(text.slice(s, e + 1)) } catch {} }
  return { text, json, model }
}
