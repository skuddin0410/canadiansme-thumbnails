// GET /api/guest-photo?name=&company=&title=   -> finds the guest's photo with Claude as the final judge
//   1) collects candidates from Fillout (all podcast forms; searched by last name, first name and company)
//      and Google Drive (guest folders shared with the service account)
//   2) scores them (first+last name, company / email domain / website, recency)
//   3) asks Claude to pick the right one (or none) and explain why
//   4) returns the chosen photo + the other candidates so the user can switch
// GET /api/guest-photo?fetch=<candidate token>  -> returns that candidate's photo (used by "pick another")
// Env: FILLOUT_API_KEY, FILLOUT_FORM_IDS (optional), FILLOUT_BASE_URL (optional),
//      GOOGLE_SA_EMAIL + GOOGLE_SA_KEY (optional, Drive), ANTHROPIC_API_KEY (or Netlify AI Gateway)
import type { Config } from "@netlify/functions"
import { createSign } from "node:crypto"
import { userFrom, unauthorized } from "../lib/auth.mts"
import { pemKey, pemDiag } from "../lib/pem.mts"

const IMG = /\.(png|jpe?g|webp|heic|heif|gif)(\?|$)/i
const norm = (s: any) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9@. ]+/g, " ").replace(/\s+/g, " ").trim()
const sleep = (ms: number) => new Promise(z => setTimeout(z, ms))
const MAX = 4_200_000

type Cand = { source: "fillout" | "drive"; name: string; company: string; title: string; email: string; website: string; form: string; when: string; url?: string; fileId?: string; filename: string; score: number; why: string[] }

// ---------------- Fillout ----------------
async function fillout(path: string, key: string, base: string, tries = 0): Promise<any> {
  const r = await fetch(base + path, { headers: { Authorization: `Bearer ${key}` } })
  if (r.status === 429 && tries < 4) { await sleep(1300); return fillout(path, key, base, tries + 1) }
  if (!r.ok) throw new Error(`Fillout ${r.status}`)
  return r.json()
}
const files = (q: any) => { const v = q?.value; const a = Array.isArray(v) ? v : v && typeof v === "object" ? [v] : []; return a.filter((f: any) => f && typeof f.url === "string").map((f: any) => ({ url: f.url, filename: f.filename || f.name || "" })) }
const val = (qs: any[], re: RegExp) => { const q = qs.find(q => re.test(q.name || "") && typeof q.value === "string" && q.value.trim()); return q ? String(q.value).trim() : "" }

function guestsIn(sub: any, form: string): Omit<Cand, "score" | "why">[] {
  const qs: any[] = sub.questions || []
  const company = val(qs, /business name|company/i), email = val(qs, /email/i), website = val(qs, /website/i)
  const photos = qs.filter(q => files(q).length && !/logo/i.test(q.name || "") && (/headshot|photo|picture|portrait|image/i.test(q.name || "") || files(q).some(f => IMG.test(f.filename) || IMG.test(f.url))))
  const out: Omit<Cand, "score" | "why">[] = []
  const slots = new Set<string>()
  qs.forEach(q => { const m = String(q.name || "").match(/guest\s*(\d)/i); if (m) slots.add(m[1]) })
  const mk = (name: string, title: string, pq: any) => { const f = pq && files(pq)[0]; if (name && f) out.push({ source: "fillout", name, company, title, email, website, form, when: sub.submissionTime, url: f.url, filename: f.filename }) }
  if (slots.size) for (const n of slots) {
    mk(val(qs, new RegExp(`guest\\s*${n}\\b.*name`, "i")), val(qs, new RegExp(`guest\\s*${n}\\b.*(title|designation)`, "i")) || (n === "1" ? val(qs, /^designation|^title/i) : ""),
       photos.find(q => new RegExp(`guest\\s*${n}\\b`, "i").test(q.name || "")) || (n === "1" ? photos.find(q => !/guest\s*[2-9]/i.test(q.name || "")) : null))
  } else mk(val(qs, /full name|founder.?s name|your name|^name/i), val(qs, /title|designation/i), photos[0])
  return out
}

// ---------------- Google Drive (service account) ----------------
async function googleToken(): Promise<string | null> {
  const email = Netlify.env.get("GOOGLE_SA_EMAIL"), key = pemKey(Netlify.env.get("GOOGLE_SA_KEY") || "")
  if (!email || !key.includes("PRIVATE KEY")) return null
  const now = Math.floor(Date.now() / 1000)
  const b64 = (o: any) => Buffer.from(JSON.stringify(o)).toString("base64url")
  const unsigned = b64({ alg: "RS256", typ: "JWT" }) + "." + b64({ iss: email, scope: "https://www.googleapis.com/auth/drive.readonly", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 })
  const sig = createSign("RSA-SHA256").update(unsigned).sign(key).toString("base64url")
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${unsigned}.${sig}` })
  const j: any = await r.json(); return j.access_token || null
}
async function drive(q: string, tok: string) {
  const u = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name,mimeType,parents,modifiedTime,size)&pageSize=25&supportsAllDrives=true&includeItemsFromAllDrives=true&corpora=allDrives`
  const r = await fetch(u, { headers: { Authorization: `Bearer ${tok}` } }); const j: any = await r.json(); return j.files || []
}
async function driveCands(first: string, last: string): Promise<Omit<Cand, "score" | "why">[]> {
  const tok = await googleToken(); if (!tok) return []
  const esc = (s: string) => s.replace(/'/g, "\\'")
  const out: Omit<Cand, "score" | "why">[] = []
  let folders = await drive(`mimeType='application/vnd.google-apps.folder' and name contains '${esc(first)}' and name contains '${esc(last)}' and trashed=false`, tok)
  // no folder with both names (e.g. a typo in the folder or the description): try the first name alone; the scorer + Claude decide
  if (!folders.length && first) folders = await drive(`mimeType='application/vnd.google-apps.folder' and name contains '${esc(first)}' and trashed=false`, tok)
  for (const f of folders.slice(0, 4)) {
    const imgs = await drive(`'${f.id}' in parents and mimeType contains 'image/' and trashed=false`, tok)
    for (const im of imgs.slice(0, 3)) out.push({ source: "drive", name: f.name, company: "", title: "", email: "", website: "", form: `Drive folder "${f.name}"`, when: im.modifiedTime, fileId: im.id, filename: im.name })
  }
  const loose = await drive(`mimeType contains 'image/' and name contains '${esc(first)}' and name contains '${esc(last)}' and trashed=false`, tok)
  for (const im of loose.slice(0, 4)) if (!out.some(o => o.fileId === im.id)) out.push({ source: "drive", name: im.name.replace(/\.[a-z]+$/i, ""), company: "", title: "", email: "", website: "", form: "Google Drive", when: im.modifiedTime, fileId: im.id, filename: im.name })
  return out
}

// ---------------- photo bytes ----------------
async function photoData(c: { source: string; url?: string; fileId?: string }): Promise<{ dataUrl?: string; error?: string }> {
  let r: Response
  if (c.source === "drive") {
    const tok = await googleToken(); if (!tok) return { error: "Drive access is not set up" }
    const meta: any = await (await fetch(`https://www.googleapis.com/drive/v3/files/${c.fileId}?fields=size,thumbnailLink,mimeType&supportsAllDrives=true`, { headers: { Authorization: `Bearer ${tok}` } })).json()
    if (Number(meta.size || 0) > MAX && meta.thumbnailLink) r = await fetch(String(meta.thumbnailLink).replace(/=s\d+$/, "=s2000"), { headers: { Authorization: `Bearer ${tok}` } })
    else r = await fetch(`https://www.googleapis.com/drive/v3/files/${c.fileId}?alt=media&supportsAllDrives=true`, { headers: { Authorization: `Bearer ${tok}` } })
  } else r = await fetch(String(c.url))
  if (!r.ok) return { error: `Could not download the photo (${r.status})` }
  const buf = Buffer.from(await r.arrayBuffer())
  if (buf.length > MAX) return { error: "The photo is larger than 4 MB — download it and drop it in." }
  return { dataUrl: `data:${r.headers.get("content-type") || "image/jpeg"};base64,${buf.toString("base64")}` }
}

// ---------------- Claude as the judge ----------------
async function judge(ep: any, cands: Cand[]): Promise<{ pick: number | null; reason: string }> {
  const key = process.env.ANTHROPIC_API_KEY
  if (!key) return { pick: cands[0] && cands[0].score >= 6 ? 0 : null, reason: cands[0] ? cands[0].why.join(", ") : "" }
  const list = cands.map((c, i) => `${i}. ${c.name} | title: ${c.title || "-"} | company: ${c.company || "-"} | email: ${c.email || "-"} | website: ${c.website || "-"} | source: ${c.source} (${c.form}) | date: ${String(c.when).slice(0, 10)} | file: ${c.filename}`).join("\n")
  const prompt = `You match a podcast guest to the correct photo record. Episode:\nTitle: ${ep.title}\nGuest (from the description): ${ep.name}\nCompany: ${ep.company || "-"}\nDescription excerpt: ${String(ep.desc || "").slice(0, 1200)}\n\nCandidates:\n${list}\n\nThe guest to match is exactly \"${ep.name}\" — the episode title/description are only context and may be about a DIFFERENT guest of the same episode; never pick a record with another person's name. Pick the candidate that is clearly THIS guest (same person: first and last name must match, allowing a small typo the guest made when filling in the form, e.g. 'Ismali' for 'Ismail', when the company, email domain or website confirms it; company, email domain or website should agree when present). Fillout records are the guests' own podcast submissions; a Google Drive folder named after the guest is also a valid match. If none is clearly the same person, pick null. Prefer the most recent matching record. Return ONLY JSON {"pick": index or null, "reason": "one short sentence"}`
  try {
    const base = "https://api.anthropic.com" // own key, direct — never the Netlify AI Gateway
    const r = await fetch(base + "/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model: Netlify.env.get("CLAUDE_MODEL") || "claude-opus-5-5", max_tokens: 300, messages: [{ role: "user", content: prompt }] }) })
    const j: any = await r.json(); const t = (j.content || []).map((c: any) => c.text || "").join("")
    const o = JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1))
    const pick = o.pick === null || o.pick === undefined ? null : Number(o.pick)
    return { pick: pick !== null && cands[pick] ? pick : null, reason: String(o.reason || "") }
  } catch { return { pick: cands[0] && cands[0].score >= 6 ? 0 : null, reason: cands[0] ? "Best score: " + cands[0].why.join(", ") : "" } }
}

function lev(a: string, b: string) { const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]); for (let j = 1; j <= b.length; j++) d[0][j] = j; for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return d[a.length][b.length] }
const tokenOf = (c: Cand) => Buffer.from(JSON.stringify({ s: c.source, u: c.url, f: c.fileId })).toString("base64url")

export default async (req: Request) => {
  if (!userFrom(req)) return unauthorized()
  const sp = new URL(req.url).searchParams
  const ftok = sp.get("fetch")
  if (ftok) { try { const o = JSON.parse(Buffer.from(ftok, "base64url").toString()); if (o.s === "fillout" && !/^https:\/\/[^/]*(amazonaws\.com|fillout\.com|zite\.com)\//.test(o.u || "")) throw 0; const p = await photoData({ source: o.s, url: o.u, fileId: o.f }); return Response.json(p, { status: p.dataUrl ? 200 : 502 }) } catch { return Response.json({ error: "bad request" }, { status: 400 }) } }

  const name = (sp.get("name") || "").trim(), company = (sp.get("company") || "").trim()
  if (!name) return Response.json({ error: "Missing guest name" }, { status: 400 })
  const toks = norm(name).split(" ").filter(t => t.length > 1 && !/^(dr|mr|mrs|ms|prof)$/.test(t))
  const first = toks[0] || "", last = toks[toks.length - 1] || ""
  const coToks = norm(company).split(" ").filter(t => t.length > 2 && !/^(inc|ltd|llc|corp|the|and|group|solutions|consulting|company)$/.test(t))
  const cands: Omit<Cand, "score" | "why">[] = []
  const searched: string[] = []
  // source chosen in the app: "fillout" (default), "drive", or "fillout,drive"
  const want = (sp.get("source") || "drive").toLowerCase() // app order: Upload -> Google Drive -> Fillout (optional, last resort)
  const key = Netlify.env.get("FILLOUT_API_KEY")
  if (key && want.includes("fillout")) {
    const base = (Netlify.env.get("FILLOUT_BASE_URL") || "https://api.fillout.com/v1/api").replace(/\/$/, "")
    try {
      const preferred = (Netlify.env.get("FILLOUT_FORM_IDS") || "").split(",").map(s => s.trim()).filter(Boolean)
      const all: any[] = await fillout("/forms", key, base).catch(() => [])
      const pod = all.filter(f => /podcast|guest|interview|speaker|talks/i.test(f.name) && !preferred.includes(f.formId))
      const forms = [...preferred.map(id => ({ formId: id, name: all.find(f => f.formId === id)?.name || id })), ...pod.map(f => ({ formId: f.formId, name: f.name }))]
      const terms = [...new Set([last, first, coToks[0]].filter(Boolean))]
      const jobs: { f: any; t: string }[] = []; forms.forEach(f => terms.forEach(t => jobs.push({ f, t })))
      for (let i = 0; i < jobs.length; i += 4) {
        const res = await Promise.all(jobs.slice(i, i + 4).map(({ f, t }) => fillout(`/forms/${f.formId}/submissions?search=${encodeURIComponent(t)}&sort=desc&limit=25`, key, base).then((j: any) => (j.responses || []).flatMap((s: any) => guestsIn(s, f.name))).catch(() => [])))
        res.flat().forEach(c => { if (!cands.some(x => x.url === c.url)) cands.push(c) })
        if (i + 4 < jobs.length) await sleep(850)
      }
      searched.push(...forms.map(f => f.name))
    } catch (e) {}
  }
    if (want.includes("drive")) { try { const d = await driveCands(first, last); cands.push(...d); searched.push("Google Drive") } catch {} }

  // score
  const scored: Cand[] = cands.map(c => {
    const n = " " + norm(c.name) + " ", why: string[] = []; let s = 0
    if (first && n.includes(" " + first + " ")) { s += 3; why.push("first name") }
    if (last && n.includes(" " + last + " ")) { s += 3; why.push("last name") }
    else if (last && last.length > 3 && n.split(" ").some(w => w.length > 3 && lev(w, last) <= 2)) { s += 2; why.push("last name (typo)") }
    const hay = norm([c.company, c.email, c.website, c.form, c.filename].join(" "))
    if (coToks.length && coToks.some(t => hay.includes(t))) { s += 3; why.push("company") }
    if (c.source === "drive" && s >= 6) { s += 1; why.push("guest folder") }
    s += Math.max(0, 1 - (Date.now() - new Date(c.when).getTime()) / (3 * 365 * 864e5))
    return { ...c, score: s, why }
  }).filter(c => c.score >= 3).sort((a, b) => b.score - a.score).slice(0, 6)

  if (!scored.length) return Response.json({ error: `No photo found for "${name}" in ${want.includes("fillout") && want.includes("drive") ? "Fillout or Google Drive" : want.includes("drive") ? "Google Drive" : "Fillout"}. Try another source or upload one.`, searchedForms: searched }, { status: 404 })
  const v = await judge({ name, company, title: sp.get("title") || "", desc: sp.get("desc") || "" }, scored)
  const alts = scored.map((c, i) => ({ i, token: tokenOf(c), label: `${c.name}${c.company ? " — " + c.company : ""} (${c.form}, ${String(c.when).slice(0, 10)})`, source: c.source }))
  if (v.pick === null) return Response.json({ error: `Couldn't confirm ${name}'s photo. ${v.reason}`.trim(), candidates: alts }, { status: 404 })
  const c = scored[v.pick]
  // hard guard: the picked record must carry this guest's name (first AND last, small typo allowed) — the episode text never overrides the name
  { const n = " " + norm(c.name) + " ", ok = (t: string) => !t || n.includes(" " + t + " ") || (t.length > 3 && n.split(" ").some(w => w.length > 3 && lev(w, t) <= 2))
    if (!(ok(first) && ok(last))) return Response.json({ error: `Couldn't confirm ${name}'s photo — the closest record is ${c.name}, a different person.`, candidates: alts }, { status: 404 }) }
  const p = await photoData(c)
  if (!p.dataUrl) return Response.json({ error: p.error, candidates: alts, picked: v.pick }, { status: 413 })
  return Response.json({ dataUrl: p.dataUrl, matchedName: c.name, company: c.company, form: c.form, source: c.source, reason: v.reason, filename: c.filename, submittedAt: c.when, candidates: alts, picked: v.pick })
}

export const config: Config = { path: "/api/guest-photo", method: "GET" }
