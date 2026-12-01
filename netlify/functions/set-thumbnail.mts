// POST /api/set-thumbnail { url, image: "data:image/jpeg;base64,..." } -> sets the video's thumbnail on YouTube.
import type { Config } from "@netlify/functions"
import { accessToken } from "../lib/youtube-auth.mts"
import { userFrom, unauthorized } from "../lib/auth.mts"

const vid = (u: string) => (u.match(/(?:youtu\.be\/|v=|\/shorts\/|\/live\/|\/embed\/)([A-Za-z0-9_-]{11})/) || u.match(/^([A-Za-z0-9_-]{11})$/))?.[1] || null

export default async (req: Request) => {
  if (!userFrom(req)) return unauthorized()
  const b: any = await req.json().catch(() => ({}))
  const id = vid(String(b.url || "").trim())
  const m = String(b.image || "").match(/^data:(image\/(?:jpeg|png));base64,(.+)$/)
  if (!id || !m) return Response.json({ error: "Need the YouTube link and the thumbnail image." }, { status: 400 })
  const bytes = Buffer.from(m[2], "base64")
  if (bytes.length > 2 * 1024 * 1024) return Response.json({ error: "Thumbnail is over YouTube's 2 MB limit." }, { status: 413 })
  const t = await accessToken()
  if (!t) return Response.json({ error: "Connect the YouTube channel first.", needsConnect: true }, { status: 401 })
  const r = await fetch(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${id}&uploadType=media`, { method: "POST", headers: { Authorization: "Bearer " + t.token, "content-type": m[1] }, body: bytes })
  const j: any = await r.json().catch(() => ({}))
  if (!r.ok) {
    const msg = j?.error?.message || `YouTube ${r.status}`
    return Response.json({ error: /forbidden|permission|not authorized/i.test(msg) ? `${msg} — the connected channel (${t.channel || "?"}) must own this video, and custom thumbnails must be enabled (verified channel).` : msg }, { status: r.status })
  }
  return Response.json({ ok: true, videoId: id, channel: t.channel, url: j?.items?.[0]?.default?.url || "" })
}

export const config: Config = { path: "/api/set-thumbnail", method: "POST" }
