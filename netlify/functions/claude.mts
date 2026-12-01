// POST /api/claude  { prompt, images?, files?, web? } -> { text, json, model }   (quick, synchronous)
import type { Config } from "@netlify/functions"
import { askClaude } from "../lib/claude.mts"
import { userFrom, unauthorized } from "../lib/auth.mts"

export default async (req: Request) => {
  if (!userFrom(req)) return unauthorized()
  let body: any
  try { body = await req.json() } catch { return Response.json({ error: "Body must be JSON" }, { status: 400 }) }
  if (!body?.prompt) return Response.json({ error: "Missing prompt" }, { status: 400 })
  try { return Response.json(await askClaude({ prompt: String(body.prompt), images: body.images, files: body.files, web: !!body.web })) }
  catch (e: any) { return Response.json({ error: String(e?.message || e) }, { status: e?.status === 429 ? 429 : e?.status === 501 ? 501 : 502 }) }
}

export const config: Config = { path: "/api/claude", method: "POST" }
