// POST /api/stash { data: dataURL or text } -> { key }   (max ~5 MB)
import type { Config } from "@netlify/functions"
import { userFrom, unauthorized } from "../lib/auth.mts"
import { uploads } from "../lib/stash.mts"

export default async (req: Request) => {
  if (!userFrom(req)) return unauthorized()
  const b: any = await req.json().catch(() => ({}))
  const d = String(b.data || "")
  if (!d || d.length > 5_600_000) return Response.json({ error: "File missing or too large (max about 4 MB)." }, { status: 413 })
  const key = crypto.randomUUID()
  await uploads().set(key, d)
  return Response.json({ key: "blob:" + key })
}

export const config: Config = { path: "/api/stash", method: "POST" }
