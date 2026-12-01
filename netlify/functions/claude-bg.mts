// POST /api/claude-bg { id, prompt, images?, files?, web? } -> 202. Long Claude jobs (hooks with research,
// AI edit chat) run in the background; poll GET /api/render-result?id=... for { status, text, json, model }.
import type { Config } from "@netlify/functions"
import { getStore } from "@netlify/blobs"
import { askClaude } from "../lib/claude.mts"
import { unstash } from "../lib/stash.mts"
import { userFrom, unauthorized } from "../lib/auth.mts"

export default async (req: Request) => {
  if (!userFrom(req)) return
  const store = getStore("renders")
  let body: any = {}
  try { body = await req.json() } catch {}
  const id = String(body.id || "")
  if (!/^[a-z0-9-]{8,64}$/i.test(id) || !body.prompt) return
  try {
    const images = await Promise.all((body.images || []).slice(0, 8).map(unstash))
    const files = await Promise.all((body.files || []).slice(0, 6).map(async (f: any) => ({ ...f, data: await unstash(f.data) })))
    const r = await askClaude({ prompt: String(body.prompt), images, files, web: !!body.web, maxTokens: 6000 })
    await store.set(id, JSON.stringify({ status: "done", ...r }))
  } catch (e: any) {
    await store.set(id, JSON.stringify({ status: "error", error: String(e?.message || e), code: e?.status || 0 }))
  }
}

export const config: Config = { path: "/api/claude-bg", method: "POST", background: true }
