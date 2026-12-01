// Large images/files are uploaded first (/api/stash) and passed to background functions as "blob:<key>",
// because background functions only accept small request bodies.
import { getStore } from "@netlify/blobs"
export const uploads = () => getStore({ name: "uploads", consistency: "strong" })
export async function unstash(v: any): Promise<string> {
  const s = String(v || "")
  if (!s.startsWith("blob:")) return s
  const key = s.slice(5)
  if (!/^[A-Za-z0-9-]{8,80}$/.test(key)) return ""
  return (await uploads().get(key)) || ""
}
