// GET /api/youtube-callback — Google returns here after you allow access; stores the refresh token.
import type { Config } from "@netlify/functions"
import { clientId, clientSecret, settings } from "../lib/youtube-auth.mts"
import { userFrom, unauthorized } from "../lib/auth.mts"

const page = (title: string, msg: string) => new Response(`<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui;background:#001A4D;color:#fff;display:grid;place-items:center;height:100vh;margin:0"><div style="max-width:520px;text-align:center"><h1 style="font-size:24px">${title}</h1><p>${msg}</p><p><a style="color:#F6AA32" href="/">Back to Thumbnail Studio</a></p></div>`, { headers: { "content-type": "text/html; charset=utf-8", "set-cookie": "yt_state=; Path=/api; Max-Age=0" } })

export default async (req: Request) => {
  if (!userFrom(req)) return new Response("Please sign in to Thumbnail Studio first.", { status: 401 })
  const u = new URL(req.url)
  const code = u.searchParams.get("code"), state = u.searchParams.get("state")
  const cookie = (req.headers.get("cookie") || "").match(/(?:^|;\s*)yt_state=([^;]+)/)?.[1]
  if (u.searchParams.get("error")) return page("Not connected", "Google access was not granted.")
  if (!code || !state || state !== cookie) return page("Not connected", "This link expired. Start again from the app.")
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ code, client_id: clientId(), client_secret: clientSecret(), redirect_uri: u.origin + "/api/youtube-callback", grant_type: "authorization_code" }) })
  const j: any = await r.json().catch(() => ({}))
  if (!j.refresh_token) return page("Not connected", "Google did not return a long-lived token: " + (j.error_description || j.error || "unknown error"))
  let channel = ""
  try { const c: any = await (await fetch("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", { headers: { Authorization: "Bearer " + j.access_token } })).json(); channel = c.items?.[0]?.snippet?.title || "" } catch {}
  await settings().setJSON("youtube", { refresh_token: j.refresh_token, channel, connectedAt: Date.now() })
  return page("YouTube connected ✓", `Thumbnails can now be added to videos on <b>${channel || "your channel"}</b>. You can close this tab.`)
}

export const config: Config = { path: "/api/youtube-callback", method: "GET" }
