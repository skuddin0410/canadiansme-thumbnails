// Recents: every generated set of thumbnails is saved so the team can reopen it later.
//   GET  /api/recents            -> { items: [...] }  (newest first, max 40)
//   GET  /api/recents?id=…       -> { state }         (everything needed to reopen the run)
//   GET  /api/recents?preview=…  -> small JPEG preview
//   POST /api/recents {id, meta, preview, state}
import { getStore } from "@netlify/blobs"
import type { Config } from "@netlify/functions"
import { userFrom, unauthorized } from "../lib/auth.mts"

const MAX = 40
const okId = (s: string | null) => !!s && /^[A-Za-z0-9_-]{6,64}$/.test(s)

export default async (req: Request) => {
  if (!userFrom(req)) return unauthorized()
  const store = getStore({ name: "recents", consistency: "strong" })
  const sp = new URL(req.url).searchParams
  if (req.method === "GET") {
    const pv = sp.get("preview")
    if (pv) {
      if (!okId(pv)) return new Response("bad id", { status: 400 })
      const d = await store.get("preview/" + pv, { type: "text" })
      if (!d) return new Response("not found", { status: 404 })
      const b64 = d.slice(d.indexOf(",") + 1)
      return new Response(Buffer.from(b64, "base64"), { headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=31536000, immutable" } })
    }
    const id = sp.get("id")
    if (id) {
      if (!okId(id)) return Response.json({ error: "bad id" }, { status: 400 })
      const state = await store.get("run/" + id, { type: "json" })
      return state ? Response.json({ state }) : Response.json({ error: "not found" }, { status: 404 })
    }
    const items = (await store.get("index", { type: "json" })) || []
    return Response.json({ items })
  }
  if (req.method === "POST") {
    const body: any = await req.json().catch(() => null)
    if (!body || !okId(body.id) || !body.state) return Response.json({ error: "bad request" }, { status: 400 })
    const id = body.id, m = body.meta || {}
    await store.setJSON("run/" + id, body.state)
    if (typeof body.preview === "string" && body.preview.startsWith("data:image/jpeg")) await store.set("preview/" + id, body.preview)
    const items: any[] = ((await store.get("index", { type: "json" })) as any[]) || []
    const item = { id, title: String(m.title || "").slice(0, 160), guest: String(m.guest || "").slice(0, 80), company: String(m.company || "").slice(0, 80), url: String(m.url || "").slice(0, 200), options: +m.options || 0, ai: +m.ai || 0, picked: !!m.picked, savedAt: Date.now() }
    const next = [item, ...items.filter(x => x.id !== id)]
    for (const old of next.slice(MAX)) { await store.delete("run/" + old.id).catch(() => {}); await store.delete("preview/" + old.id).catch(() => {}) }
    await store.setJSON("index", next.slice(0, MAX))
    return Response.json({ items: next.slice(0, MAX) })
  }
  return new Response("method not allowed", { status: 405 })
}

export const config: Config = { path: "/api/recents" }
