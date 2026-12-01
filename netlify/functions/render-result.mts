// GET /api/render-result?id=...  -> { status: "pending" | "done" | "error", image?, error? }
import type { Config } from "@netlify/functions"
import { getStore } from "@netlify/blobs"
import { userFrom, unauthorized } from "../lib/auth.mts"

export default async (req: Request) => {
  if (!userFrom(req)) return unauthorized()
  const id = new URL(req.url).searchParams.get("id") || ""
  if (!/^[a-z0-9-]{8,64}$/i.test(id)) return Response.json({ error: "bad id" }, { status: 400 })
  const store = getStore("renders")
  const v = await store.get(id)
  if (!v) return Response.json({ status: "pending" })
  const j = JSON.parse(v)
  if (j.status !== "pending") await store.delete(id)
  return Response.json(j)
}

export const config: Config = { path: "/api/render-result", method: "GET" }
