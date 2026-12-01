// POST /api/login {id, password} -> signs in.  GET /api/login -> {user} or 401.  DELETE /api/login -> signs out.
import type { Config } from "@netlify/functions"
import { checkPassword, sessionCookie, clearCookie, userFrom, userCount } from "../lib/auth.mts"

export default async (req: Request) => {
  if (req.method === "GET") { const u = userFrom(req); return u ? Response.json({ user: u }) : Response.json({ error: "Please sign in.", configured: userCount() > 0, people: userCount() }, { status: 401 }) }
  if (req.method === "DELETE") return new Response(null, { status: 204, headers: { "set-cookie": clearCookie } })
  const b: any = await req.json().catch(() => ({}))
  if (!process.env.APP_USERS) return Response.json({ error: "No team IDs are set up yet (APP_USERS)." }, { status: 503 })
  const u = checkPassword(b.id, b.password)
  if (!u) { await new Promise(r => setTimeout(r, 900)); return Response.json({ error: "Wrong ID or password." }, { status: 401 }) }
  return Response.json({ user: u }, { headers: { "set-cookie": sessionCookie(u) } })
}

export const config: Config = { path: "/api/login" }
