// The HTTP Request step. Requests leave from our worker, so they may only go
// to public addresses: a workflow must not be able to reach the worker's own
// network, a cloud provider's metadata service or anything else that is only
// visible from the inside. No Trigger.dev imports, so the unit tests can load
// this file.

import { lookup as dnsLookup, type LookupAddress } from "node:dns"
import { BlockList, isIP, type LookupFunction } from "node:net"
import { Agent, fetch as undiciFetch } from "undici"

import { StepInputError } from "./retry.ts"

// Addresses that are private, local or otherwise not on the public internet.
const blocked = new BlockList()
for (const [network, prefix] of [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, incl. cloud metadata (169.254.169.254)
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relays
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, incl. broadcast
] as const) {
  blocked.addSubnet(network, prefix, "ipv4")
}
for (const [network, prefix] of [
  ["::", 96], // unspecified, loopback (::1) and IPv4-compatible
  ["64:ff9b::", 96], // NAT64: wraps an IPv4 address
  ["100::", 64], // discard
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4: wraps an IPv4 address
  ["fc00::", 7], // unique local, incl. AWS metadata (fd00:ec2::254)
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
] as const) {
  blocked.addSubnet(network, prefix, "ipv6")
}

// True when an IP address must not be called from the worker. IPv4 addresses
// written as IPv6 (::ffff:10.0.0.1) are checked as IPv4. Anything that isn't
// an IP address is refused too.
export function isBlockedAddress(address: string) {
  const bare = address.replace(/^\[|\]$/g, "").replace(/%.*$/, "")
  const family = isIP(bare)
  if (family === 4) return blocked.check(bare, "ipv4")
  if (family === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(bare)
    if (mapped) return blocked.check(mapped[1], "ipv4")
    return blocked.check(bare, "ipv6")
  }
  return true
}

type AddressCheck = (address: string) => boolean

class BlockedAddressError extends Error {
  name = "BlockedAddressError"
}

function refusal(host: string) {
  return `${host} is a private or local address, which a workflow can't call`
}

function resolveAll(host: string) {
  return new Promise<LookupAddress[]>((resolve, reject) =>
    dnsLookup(host, { all: true }, (error, addresses) =>
      error ? reject(error) : resolve(addresses)
    )
  )
}

// Refuses a URL whose host is, or resolves to, an address that isn't allowed.
// Every address the name resolves to is checked.
async function assertPublicHost(url: URL, isAllowed: AddressCheck) {
  const host = url.hostname.replace(/^\[|\]$/g, "")
  if (isIP(host)) {
    if (!isAllowed(host)) throw new StepInputError(refusal(host))
    return
  }
  let addresses: LookupAddress[]
  try {
    addresses = await resolveAll(host)
  } catch {
    throw new StepInputError(
      `${host} could not be found. Check the address for typos.`
    )
  }
  if (addresses.length === 0 || addresses.some((a) => !isAllowed(a.address))) {
    throw new StepInputError(refusal(host))
  }
}

// The lookup the connection itself uses. It repeats the check, so a name
// that answers with a public address first and a private one a moment later
// (DNS rebinding) still can't get through.
function guardedLookup(isAllowed: AddressCheck): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error, "", 4)
      const list = addresses as LookupAddress[]
      if (list.length === 0 || list.some((a) => !isAllowed(a.address))) {
        return callback(new BlockedAddressError(refusal(hostname)), "", 4)
      }
      if (options.all) callback(null, list)
      else callback(null, list[0].address, list[0].family)
    })
  }
}

export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"]
const BODY_METHODS = new Set(["POST", "PUT", "PATCH"])
// Headers the connection sets by itself.
const RESERVED_HEADERS = new Set([
  "host",
  "content-length",
  "connection",
  "transfer-encoding",
])

// "Name: value" lines → headers. Blank lines are ignored.
export function parseHeaders(text: string) {
  const headers: Record<string, string> = {}
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const colon = line.indexOf(":")
    const name = colon > 0 ? line.slice(0, colon).trim() : ""
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) {
      throw new StepInputError(
        `The header line "${line.slice(0, 60)}" should look like "Name: value"`
      )
    }
    if (RESERVED_HEADERS.has(name.toLowerCase())) {
      throw new StepInputError(`The ${name} header is set automatically`)
    }
    headers[name] = line.slice(colon + 1).trim()
  }
  return headers
}

function parseUrl(raw: string) {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new StepInputError(
      `"${raw}" is not a valid URL. It should start with https://`
    )
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new StepInputError(`Only http and https URLs can be called`)
  }
  if (url.username || url.password) {
    throw new StepInputError(
      "Put the login in an Authorization header instead of in the URL"
    )
  }
  return url
}

function looksLikeJson(text: string) {
  const trimmed = text.trim()
  if (!/^[[{]/.test(trimmed)) return false
  try {
    JSON.parse(trimmed)
    return true
  } catch {
    return false
  }
}

// Reads a response as text, giving up once it is larger than maxBytes.
async function readCapped(
  response: { headers: { get(name: string): string | null }; body: unknown },
  maxBytes: number
) {
  const tooLarge = () =>
    new StepInputError(
      `The response is larger than ${Math.round(maxBytes / 1024)} KB, which is the most this step reads`
    )
  if (Number(response.headers.get("content-length")) > maxBytes) {
    throw tooLarge()
  }
  const body = response.body as ReadableStream<Uint8Array> | null
  if (!body) return ""

  const reader = body.getReader()
  const decoder = new TextDecoder()
  let text = ""
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw tooLarge()
    }
    text += decoder.decode(value, { stream: true })
  }
  return text + decoder.decode()
}

export const MAX_RESPONSE_BYTES = 1024 * 1024
const MAX_REDIRECTS = 5

export type HttpRequest = {
  method: string
  url: string
  // "Name: value" lines.
  headers?: string
  body?: string
  timeoutMs: number
  maxBytes?: number
  // Which addresses may be called. The default is public ones only; the
  // tests pass their own to reach a server on this machine.
  isAllowed?: AddressCheck
}

// Makes the request and returns the HTTP Request step's outputs. Redirects
// are followed by hand so each new address is checked like the first. An
// answer outside 200–299 is an error that carries the start of the body.
export async function httpRequest({
  method: rawMethod,
  url: rawUrl,
  headers: headerText = "",
  body: rawBody = "",
  timeoutMs,
  maxBytes = MAX_RESPONSE_BYTES,
  isAllowed = (address) => !isBlockedAddress(address),
}: HttpRequest) {
  let method = rawMethod.trim().toUpperCase() || "GET"
  if (!HTTP_METHODS.includes(method)) {
    throw new StepInputError(
      `"${rawMethod}" is not a method this step supports. Use one of ${HTTP_METHODS.join(", ")}.`
    )
  }
  let url = parseUrl(rawUrl)
  let headers = parseHeaders(headerText)
  let body = BODY_METHODS.has(method) && rawBody.trim() ? rawBody : undefined
  const hasHeader = (name: string) =>
    Object.keys(headers).some((key) => key.toLowerCase() === name)
  if (body !== undefined && !hasHeader("content-type")) {
    headers["Content-Type"] = looksLikeJson(body)
      ? "application/json"
      : "text/plain; charset=utf-8"
  }

  const signal = AbortSignal.timeout(timeoutMs)
  const agent = new Agent({ connect: { lookup: guardedLookup(isAllowed) } })
  try {
    for (let hop = 0; ; hop++) {
      await assertPublicHost(url, isAllowed)
      const response = await undiciFetch(url, {
        method,
        headers,
        body,
        redirect: "manual",
        signal,
        dispatcher: agent,
      })

      const location = response.headers.get("location")
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel().catch(() => undefined)
        if (hop >= MAX_REDIRECTS) {
          throw new StepInputError(
            `The address redirected more than ${MAX_REDIRECTS} times`
          )
        }
        const next = parseUrl(new URL(location, url).toString())
        // Like a browser: a redirected POST becomes a GET unless the server
        // asks to keep it (307/308).
        if (
          response.status === 303 ||
          (response.status < 303 && method === "POST")
        ) {
          method = "GET"
          body = undefined
        }
        // Another site doesn't get this one's headers (they may hold a key).
        if (next.origin !== url.origin) headers = {}
        url = next
        continue
      }

      const text = await readCapped(response, maxBytes)
      if (!response.ok) {
        const start = text.trim().replace(/\s+/g, " ").slice(0, 300)
        const message = `${url.host} answered ${response.status}${
          response.statusText ? ` ${response.statusText}` : ""
        }${start ? `: ${start}` : ""}`
        // A 4xx is about the request itself; asking again gives the same
        // answer. A busy or failing server (and "slow down") may recover.
        const retryable =
          response.status >= 500 ||
          response.status === 408 ||
          response.status === 429
        throw retryable ? new Error(message) : new StepInputError(message)
      }

      const isJson =
        /\bjson\b/i.test(response.headers.get("content-type") ?? "") ||
        looksLikeJson(text)
      let parsed: unknown = text
      if (isJson) {
        try {
          parsed = JSON.parse(text)
        } catch {
          // Labelled as JSON but isn't: keep the text.
        }
      }
      return { status: response.status, ok: true, body: parsed }
    }
  } catch (error) {
    if (error instanceof StepInputError) throw error
    if (signal.aborted) {
      throw new Error(
        `${url.host} did not answer within ${Math.round(timeoutMs / 1000)}s (timed out)`
      )
    }
    // undici reports network problems as "fetch failed" with the reason
    // underneath.
    const cause = error instanceof Error ? (error.cause ?? error) : error
    if (cause instanceof BlockedAddressError) {
      throw new StepInputError(cause.message)
    }
    const reason = cause instanceof Error ? cause.message : String(cause)
    throw new Error(`Could not reach ${url.host}: ${reason}`)
  } finally {
    await agent.destroy().catch(() => undefined)
  }
}
