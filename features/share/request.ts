import { rateLimit } from "@/lib/rate-limit"
import { clientIp } from "./lib"

// Counts a request to a public share route against the visitor's limit.
// Returns the response to send when they are over it.
export async function limitShareRequest(
  headers: Headers
): Promise<Response | undefined> {
  const limited = await rateLimit("share", clientIp(headers))
  if (limited.ok) return undefined

  return new Response("Too many requests. Try again shortly.", {
    status: 429,
    headers: { "Retry-After": String(limited.retryAfterSeconds) },
  })
}

// What every share route answers for a wrong token, a link that is turned
// off, or anything the link doesn't cover. Never says which.
export function shareNotFound() {
  return new Response("Not found", {
    status: 404,
    headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
  })
}
