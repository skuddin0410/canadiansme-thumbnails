// Team login: IDs and passwords live in the APP_USERS environment variable as  id:password,id2:password2
// A signed, HttpOnly cookie keeps people signed in for 30 days. Every /api function checks it.
import { createHmac, createHash, timingSafeEqual } from "node:crypto"

// Forgiving parser: commas, semicolons or new lines between people; spaces and quotes around values are ignored
const users = () => Object.fromEntries(String(process.env.APP_USERS || "").replace(/^\s*["']|["']\s*$/g, "").split(/[,;\n]+/).map(p => p.trim()).filter(p => p.includes(":")).map(p => [p.slice(0, p.indexOf(":")).trim().replace(/^["']|["']$/g, "").toLowerCase(), p.slice(p.indexOf(":") + 1).trim().replace(/^["']|["']$/g, "")]).filter(([u, pw]) => u && pw))
export const userCount = () => Object.keys(users()).length
const secret = () => process.env.APP_SECRET || createHash("sha256").update("csme-thumbs|" + (process.env.APP_USERS || "")).digest("hex")
const sig = (v: string) => createHmac("sha256", secret()).update(v).digest("base64url")
const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y) }

export const DAYS = 30
export function checkPassword(id: string, pw: string): string | null {
  const u = users(), key = String(id || "").trim().toLowerCase()
  return u[key] !== undefined && same(u[key], String(pw || "").trim()) ? key : null
}
export function sessionCookie(id: string) {
  const exp = Date.now() + DAYS * 864e5, v = `${encodeURIComponent(id)}.${exp}`
  return `csme_s=${v}.${sig(v)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${DAYS * 86400}`
}
export const clearCookie = "csme_s=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0"
export function userFrom(req: Request): string | null {
  if (!Object.keys(users()).length) return null // no IDs configured -> nobody gets in
  const c = (req.headers.get("cookie") || "").match(/(?:^|;\s*)csme_s=([^;]+)/)?.[1]
  if (!c) return null
  const [id, exp, s] = c.split(".")
  if (!id || !exp || !s || !same(s, sig(`${id}.${exp}`)) || +exp < Date.now()) return null
  const name = decodeURIComponent(id)
  return users()[name] !== undefined ? name : null // removing someone from APP_USERS signs them out
}
export const unauthorized = () => Response.json({ error: "Please sign in.", login: true }, { status: 401 })
