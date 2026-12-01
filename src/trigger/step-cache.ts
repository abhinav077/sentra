import { createHash } from "node:crypto"

// The cache key of an Act step: its resolved instruction plus the page it runs
// on (origin and path, without the query or hash, which often carry session
// IDs). A different instruction or page means a fresh AI lookup.
export function stepCacheKey(instruction: string, pageUrl: string) {
  let page = pageUrl
  try {
    const url = new URL(pageUrl)
    page = `${url.origin}${url.pathname}`
  } catch {
    // about:blank and similar: use as is.
  }
  return createHash("sha256")
    .update(JSON.stringify([instruction.trim(), page]))
    .digest("hex")
    .slice(0, 32)
}
