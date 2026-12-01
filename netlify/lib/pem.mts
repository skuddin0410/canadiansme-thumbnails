// Turns whatever was pasted into GOOGLE_SA_KEY into a valid PEM private key:
// the private_key text (with \n or real line breaks, with or without quotes), the whole JSON key file,
// or just the base64 body.
export function pemKey(raw: string): string {
  let k = String(raw || "").trim()
  if (k.startsWith("{")) { try { k = JSON.parse(k).private_key || k } catch { const m = k.match(/"private_key"\s*:\s*"([^"]+)"/); if (m) k = m[1] } }
  k = k.replace(/^['"]+|['"]+,?$/g, "").replace(/\\\\n/g, "\n").replace(/\\n/g, "\n").replace(/\\r/g, "")
  let m = k.match(/-----BEGIN ([A-Z ]*PRIVATE KEY)-----([\s\S]*?)-----END [A-Z ]*PRIVATE KEY-----/)
  let label = m ? m[1] : "PRIVATE KEY", body = (m ? m[2] : k).replace(/[^A-Za-z0-9+/=]/g, "")
  if (!m && !/^MII/.test(body)) return k // not a key at all
  return `-----BEGIN ${label}-----\n${body.match(/.{1,64}/g)!.join("\n")}\n-----END ${label}-----\n`
}
// Safe description of what was pasted (never reveals the key itself)
export function pemDiag(raw: string): string {
  const k = String(raw || "")
  if (!k.trim()) return "GOOGLE_SA_KEY is empty"
  return `GOOGLE_SA_KEY doesn't look like a private key (length ${k.length}${k.trim().startsWith("{") ? ", looks like JSON" : ""}${/BEGIN/.test(k) ? ", has BEGIN" : ", no BEGIN line"}${/END/.test(k) ? ", has END" : ", no END line"})`
}
