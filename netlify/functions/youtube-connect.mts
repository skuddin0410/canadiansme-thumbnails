// GET /api/youtube-connect -> sends you to Google to allow this app to set thumbnails on the channel.
// GET /api/youtube-connect?status=1 -> { connected, channel, configured }
import type { Config } from "@netlify/functions"
import { SCOPES, clientId, settings } from "../lib/youtube-auth.mts"
import { userFrom, unauthorized } from "../lib/auth.mts"

export default async (req: Request) => {
  if (!userFrom(req)) return new Response("Please sign in to Thumbnail Studio first.", { status: 401 })
  const u = new URL(req.url)
  if (u.searchParams.get("status")) {
    const s: any = await settings().get("youtube", { type: "json" })
    return Response.json({ configured: !!clientId(), connected: !!s?.refresh_token, channel: s?.channel || "" })
  }
  if (!clientId()) return new Response("Add YT_OAUTH_CLIENT_ID and YT_OAUTH_CLIENT_SECRET in Netlify first.", { status: 501 })
  const state = crypto.randomUUID()
  const auth = new URL("https://accounts.google.com/o/oauth2/v2/auth")
  auth.search = new URLSearchParams({ client_id: clientId(), redirect_uri: u.origin + "/api/youtube-callback", response_type: "code", scope: SCOPES, access_type: "offline", prompt: "consent", include_granted_scopes: "true", state }).toString()
  return new Response(null, { status: 302, headers: { location: auth.toString(), "set-cookie": `yt_state=${state}; Path=/api; HttpOnly; Secure; SameSite=Lax; Max-Age=600` } })
}

export const config: Config = { path: "/api/youtube-connect", method: "GET" }
