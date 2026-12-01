// GET /api/health -> checks every connection the studio uses (no image is generated, nothing is charged except a tiny Claude call)
import type { Config } from "@netlify/functions"
import { createSign } from "node:crypto"
import { accessToken, clientId } from "../lib/youtube-auth.mts"
import { userFrom, unauthorized } from "../lib/auth.mts"

function pemKey(raw: string) {
  let k = String(raw || "").trim().replace(/^"|"$/g, "").replace(/\\n/g, "\n")
  const m = k.match(/-----BEGIN ([A-Z ]*PRIVATE KEY)-----([\s\S]*?)-----END [A-Z ]*PRIVATE KEY-----/)
  if (!m) return k
  const body = m[2].replace(/[^A-Za-z0-9+/=]/g, "")
  return `-----BEGIN ${m[1]}-----\n${body.match(/.{1,64}/g)!.join("\n")}\n-----END ${m[1]}-----\n`
}
async function check(name: string, fn: () => Promise<string>) {
  try { return { name, ok: true, detail: await fn() } } catch (e: any) { return { name, ok: false, detail: String(e?.message || e).slice(0, 300) } }
}
export default async (req: Request) => {
  if (!userFrom(req)) return unauthorized()
  const results = await Promise.all([
    check("YouTube", async () => {
      const k = Netlify.env.get("YOUTUBE_API_KEY"); if (!k) throw new Error("YOUTUBE_API_KEY missing")
      const j: any = await (await fetch(`https://www.googleapis.com/youtube/v3/videos?part=snippet&id=Q6zgmaPl-dI&key=${k}`)).json()
      if (j.error) throw new Error(j.error.message); return `OK — read "${j.items?.[0]?.snippet?.title?.slice(0, 50)}…"`
    }),
    check("Fillout", async () => {
      const k = Netlify.env.get("FILLOUT_API_KEY"); if (!k) throw new Error("FILLOUT_API_KEY missing")
      const base = (Netlify.env.get("FILLOUT_BASE_URL") || "https://api.fillout.com/v1/api").replace(/\/$/, "")
      const r = await fetch(base + "/forms", { headers: { Authorization: `Bearer ${k}` } }); if (!r.ok) throw new Error(`Fillout ${r.status}`)
      const f: any[] = await r.json(); return `OK — ${f.length} forms visible`
    }),
    check("Claude", async () => {
      const k = process.env.ANTHROPIC_API_KEY; if (!k) throw new Error("ANTHROPIC_API_KEY missing")
      const base = (process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com").replace(/\/$/, "")
      const r = await fetch(base + "/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": k, "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model: "claude-haiku-5-5", max_tokens: 5, messages: [{ role: "user", content: "Say OK" }] }) })
      const j: any = await r.json(); if (!r.ok) throw new Error(j?.error?.message || `Claude ${r.status}`)
      return `OK — your own Anthropic key · lead model ${process.env.CLAUDE_MODEL || "claude-opus-5-5"}`
    }),
    check("OpenAI images", async () => {
      const k = process.env.OPENAI_API_KEY; if (!k) throw new Error("OPENAI_API_KEY missing")
      const base = (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "")
      const r = await fetch(base + "/models", { headers: { Authorization: `Bearer ${k}` } }); const j: any = await r.json()
      if (!r.ok) throw new Error(j?.error?.message || `OpenAI ${r.status}`)
      const img = (j.data || []).map((m: any) => m.id).filter((id: string) => /image/.test(id))
      return `Key OK — image models: ${img.slice(0, 5).join(", ") || "none listed"} (credits are only checked on a real render)`
    }),
    check("Gemini (backup)", async () => {
      if (!process.env.GEMINI_API_KEY) throw new Error("not available"); return `OK — ${process.env.GOOGLE_GEMINI_BASE_URL ? "via Netlify AI Gateway" : "your own key"}`
    }),
    check("Google Drive", async () => {
      const email = Netlify.env.get("GOOGLE_SA_EMAIL"), key = pemKey(Netlify.env.get("GOOGLE_SA_KEY") || "")
      if (!email || !key.includes("PRIVATE KEY")) throw new Error("GOOGLE_SA_EMAIL / GOOGLE_SA_KEY missing or not a private key")
      const now = Math.floor(Date.now() / 1000), b64 = (o: any) => Buffer.from(JSON.stringify(o)).toString("base64url")
      const u = b64({ alg: "RS256", typ: "JWT" }) + "." + b64({ iss: email, scope: "https://www.googleapis.com/auth/drive.readonly", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 })
      const sig = createSign("RSA-SHA256").update(u).sign(key).toString("base64url")
      const t: any = await (await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${u}.${sig}` })).json()
      if (!t.access_token) throw new Error("Google login failed: " + (t.error_description || t.error || "unknown"))
      const q = encodeURIComponent("mimeType='application/vnd.google-apps.folder' and name contains 'Omran' and trashed=false")
      const j: any = await (await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(name)&supportsAllDrives=true&includeItemsFromAllDrives=true&corpora=allDrives`, { headers: { Authorization: `Bearer ${t.access_token}` } })).json()
      if (j.error) throw new Error(j.error.message)
      return j.files?.length ? `OK — can see guest folders (e.g. "${j.files[0].name}")` : "Logged in, but no guest folders visible yet — share the \"Stay Tuned Posting\" folder with the service account"
    }),
    check("YouTube channel (Add to video)", async () => {
      if (!clientId()) throw new Error("YT_OAUTH_CLIENT_ID / YT_OAUTH_CLIENT_SECRET missing")
      const t = await accessToken(); if (!t) throw new Error("not connected yet — open /api/youtube-connect once")
      return `OK — connected to "${t.channel || "channel"}"`
    }),
  ])
  return Response.json({ checkedAt: new Date().toISOString(), results })
}
export const config: Config = { path: "/api/health", method: "GET" }
