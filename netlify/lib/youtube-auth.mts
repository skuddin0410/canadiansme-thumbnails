// YouTube channel connection (OAuth) used to set a video's thumbnail. The refresh token lives in Netlify Blobs.
import { getStore } from "@netlify/blobs"
export const SCOPES = "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly"
export const settings = () => getStore({ name: "settings", consistency: "strong" })
export const clientId = () => process.env.YT_OAUTH_CLIENT_ID || ""
export const clientSecret = () => process.env.YT_OAUTH_CLIENT_SECRET || ""
export async function accessToken(): Promise<{ token: string; channel: string } | null> {
  const s: any = await settings().get("youtube", { type: "json" })
  if (!s?.refresh_token || !clientId()) return null
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: clientId(), client_secret: clientSecret(), refresh_token: s.refresh_token, grant_type: "refresh_token" }) })
  const j: any = await r.json().catch(() => ({}))
  if (!j.access_token) return null
  return { token: j.access_token, channel: s.channel || "" }
}
