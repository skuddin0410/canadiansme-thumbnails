// GET /api/youtube?url=<YouTube link> -> { id, title, description, channel, publishedAt }
// Works for unlisted videos. Uses the YouTube Data API when YOUTUBE_API_KEY is set,
// otherwise reads the public watch page (no key needed).
import type { Config } from "@netlify/functions"
import { userFrom, unauthorized } from "../lib/auth.mts"

function videoId(u: string): string | null {
  const m = u.match(/(?:youtu\.be\/|v=|\/shorts\/|\/live\/|\/embed\/)([A-Za-z0-9_-]{11})/) || u.match(/^([A-Za-z0-9_-]{11})$/)
  return m ? m[1] : null
}

async function viaApi(id: string, key: string) {
  const r = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=snippet&id=${id}&key=${key}`)
  if (!r.ok) throw new Error(`YouTube API ${r.status}`)
  const j: any = await r.json()
  const s = j.items?.[0]?.snippet
  if (!s) throw new Error("Video not found (check the link)")
  return { id, title: s.title, description: s.description, channel: s.channelTitle, publishedAt: s.publishedAt }
}

async function viaPage(id: string) {
  const r = await fetch(`https://www.youtube.com/watch?v=${id}&hl=en`, {
    headers: { "Accept-Language": "en-US,en;q=0.9", "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36", Cookie: "CONSENT=YES+1" },
  })
  const html = await r.text()
  const m = html.match(/ytInitialPlayerResponse\s*=\s*(\{.+?\})\s*;\s*(?:var\s|<\/script)/s)
  if (!m) throw new Error("Could not read the video page — add YOUTUBE_API_KEY in Netlify")
  const p = JSON.parse(m[1])
  const v = p.videoDetails
  if (!v) throw new Error("Video not found or private")
  return { id, title: v.title, description: v.shortDescription || "", channel: v.author, publishedAt: p.microformat?.playerMicroformatRenderer?.publishDate || "" }
}

export default async (req: Request) => {
  if (!userFrom(req)) return unauthorized()
  const url = new URL(req.url).searchParams.get("url") || ""
  const id = videoId(url.trim())
  if (!id) return Response.json({ error: "That doesn't look like a YouTube link." }, { status: 400 })
  const key = Netlify.env.get("YOUTUBE_API_KEY")
  try {
    const data = key ? await viaApi(id, key) : await viaPage(id)
    return Response.json(data)
  } catch (e: any) {
    if (key) { try { return Response.json(await viaPage(id)) } catch {} }
    try { // last resort: oEmbed gives the title (works for unlisted videos) — description must then be pasted
      const o: any = await (await fetch(`https://www.youtube.com/oembed?format=json&url=https://www.youtube.com/watch?v=${id}`)).json()
      if (o?.title) return Response.json({ id, title: o.title, description: "", channel: o.author_name, partial: true })
    } catch {}
    return Response.json({ error: String(e?.message || e) }, { status: 502 })
  }
}

export const config: Config = { path: "/api/youtube", method: "GET" }
