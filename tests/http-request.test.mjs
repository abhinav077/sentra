import assert from "node:assert/strict"
import { lookup } from "node:dns/promises"
import { createServer } from "node:http"
import test from "node:test"

import {
  httpRequest,
  isBlockedAddress,
  parseHeaders,
} from "../src/trigger/http.ts"
import { StepInputError } from "../src/trigger/retry.ts"

test("private, local and metadata addresses are blocked; public ones aren't", () => {
  for (const address of [
    "127.0.0.1",
    "127.8.9.10",
    "10.0.0.5",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "255.255.255.255",
    "::1",
    "::",
    "[::1]",
    "fe80::1",
    "fe80::1%eth0",
    "fd00:ec2::254",
    "fc00::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:10.1.2.3",
    "::ffff:a9fe:a9fe",
    "64:ff9b::7f00:1",
    "2002:7f00:1::1",
    "not-an-ip",
    "",
  ]) {
    assert.equal(isBlockedAddress(address), true, address)
  }
  for (const address of [
    "8.8.8.8",
    "93.184.216.34",
    "172.15.0.1",
    "172.32.0.1",
    "192.169.0.1",
    "100.63.255.255",
    "2606:4700:4700::1111",
    "::ffff:8.8.8.8",
  ]) {
    assert.equal(isBlockedAddress(address), false, address)
  }
})

test("headers are read one per line", () => {
  assert.deepEqual(
    parseHeaders("Authorization: Bearer a:b\n\n  X-Api-Key:  k1  \r\nAccept:"),
    { Authorization: "Bearer a:b", "X-Api-Key": "k1", Accept: "" }
  )
  assert.deepEqual(parseHeaders(""), {})
  assert.throws(() => parseHeaders("just some text"), StepInputError)
  assert.throws(() => parseHeaders("Bad Name: x"), /should look like/)
  assert.throws(() => parseHeaders("Host: internal"), /set automatically/)
})

// A server on this machine. The step refuses it by default, so the tests
// allow loopback explicitly.
const loopbackOnly = (address) => address === "127.0.0.1"
const seen = []

function listen(handler) {
  return new Promise((resolve) => {
    const server = createServer(handler)
    server.listen(0, "127.0.0.1", () =>
      resolve({ server, origin: `http://127.0.0.1:${server.address().port}` })
    )
  })
}

const other = await listen((request, response) => {
  seen.push({ url: request.url, headers: request.headers })
  response.end("other site")
})

const main = await listen((request, response) => {
  let body = ""
  request.on("data", (chunk) => (body += chunk))
  request.on("end", () => {
    seen.push({
      url: request.url,
      method: request.method,
      headers: request.headers,
      body,
    })
    const json = (status, value) => {
      response.writeHead(status, { "Content-Type": "application/json" })
      response.end(JSON.stringify(value))
    }
    const redirect = (status, location) => {
      response.writeHead(status, { Location: location })
      response.end()
    }
    switch (request.url) {
      case "/json":
        return json(200, { items: [1, 2], method: request.method })
      case "/echo":
        return json(201, {
          method: request.method,
          type: request.headers["content-type"],
          body,
        })
      case "/text":
        return response.end("plain words")
      case "/sneaky-json":
        return response.end('{"looks":"like json"}')
      case "/missing":
        response.writeHead(404, { "Content-Type": "text/plain" })
        return response.end("No such thing here\n")
      case "/broken":
        return json(503, { error: "try later" })
      case "/hop":
        return redirect(302, "/json")
      case "/see-other":
        return redirect(303, "/echo")
      case "/keep-method":
        return redirect(307, "/echo")
      case "/away":
        return redirect(302, `${other.origin}/landing`)
      case "/to-metadata":
        return redirect(302, "http://169.254.169.254/latest/meta-data/")
      case "/to-file":
        return redirect(302, "file:///etc/passwd")
      case "/forever":
        return redirect(302, "/forever")
      case "/large":
        return response.end("x".repeat(5000))
      case "/slow":
        return // never answers
      default:
        return json(200, {})
    }
  })
})

test.after(() => {
  main.server.closeAllConnections()
  main.server.close()
  other.server.close()
})

const call = (path, options = {}) =>
  httpRequest({
    method: "GET",
    url: `${main.origin}${path}`,
    timeoutMs: 5000,
    isAllowed: loopbackOnly,
    ...options,
  })

test("a JSON answer is parsed, text stays text", async () => {
  assert.deepEqual(await call("/json"), {
    status: 200,
    ok: true,
    body: { items: [1, 2], method: "GET" },
  })
  assert.deepEqual(await call("/text"), {
    status: 200,
    ok: true,
    body: "plain words",
  })
  // JSON that isn't labelled as JSON is still parsed.
  assert.deepEqual((await call("/sneaky-json")).body, { looks: "like json" })
})

test("a POST sends its body and headers; a GET sends no body", async () => {
  const posted = await call("/echo", {
    method: "post",
    headers: "X-Api-Key: secret",
    body: '{"name":"Ada"}',
  })
  assert.deepEqual(posted, {
    status: 201,
    ok: true,
    body: { method: "POST", type: "application/json", body: '{"name":"Ada"}' },
  })
  assert.equal(seen.at(-1).headers["x-api-key"], "secret")

  const text = await call("/echo", { method: "PUT", body: "hello" })
  assert.equal(text.body.type, "text/plain; charset=utf-8")

  const got = await call("/echo", { method: "GET", body: "ignored" })
  assert.equal(got.body.body, "")
  await assert.rejects(call("/json", { method: "TRACE" }), StepInputError)
})

test("an answer outside 2xx fails with the status and the start of the body", async () => {
  await assert.rejects(call("/missing"), (error) => {
    assert.ok(error instanceof StepInputError)
    assert.match(error.message, /answered 404 Not Found: No such thing here$/)
    return true
  })
  // A server error may pass, so it isn't final.
  await assert.rejects(call("/broken"), (error) => {
    assert.ok(!(error instanceof StepInputError))
    assert.match(error.message, /answered 503.*try later/)
    return true
  })
})

test("redirects are followed, each one checked like the first address", async () => {
  assert.equal((await call("/hop")).body.method, "GET")
  // 303 turns a POST into a GET; 307 keeps it.
  const seeOther = await call("/see-other", { method: "POST", body: "x" })
  assert.deepEqual([seeOther.body.method, seeOther.body.body], ["GET", ""])
  const kept = await call("/keep-method", { method: "POST", body: "x" })
  assert.deepEqual([kept.body.method, kept.body.body], ["POST", "x"])

  await assert.rejects(call("/to-metadata"), (error) => {
    assert.ok(error instanceof StepInputError)
    assert.match(error.message, /169\.254\.169\.254 is a private or local/)
    return true
  })
  await assert.rejects(call("/to-file"), /Only http and https/)
  await assert.rejects(call("/forever"), /redirected more than 5 times/)
})

test("a redirect to another site doesn't carry the headers along", async () => {
  const result = await call("/away", { headers: "Authorization: Bearer key" })
  assert.equal(result.body, "other site")
  const landing = seen.findLast((request) => request.url === "/landing")
  assert.equal(landing.headers.authorization, undefined)
  const first = seen.findLast((request) => request.url === "/away")
  assert.equal(first.headers.authorization, "Bearer key")
})

test("large answers and slow servers are cut off", async () => {
  await assert.rejects(call("/large", { maxBytes: 1024 }), (error) => {
    assert.ok(error instanceof StepInputError)
    assert.match(error.message, /larger than 1 KB/)
    return true
  })
  const startedAt = Date.now()
  await assert.rejects(call("/slow", { timeoutMs: 300 }), /timed out/)
  assert.ok(Date.now() - startedAt < 3000)
})

test("the connection checks the address again (DNS rebinding)", async () => {
  // The name passes the first check, then "changes" to a private address
  // before the connection is made.
  const answers = await lookup("localhost", { all: true })
  let checked = 0
  const port = new URL(main.origin).port
  await assert.rejects(
    httpRequest({
      method: "GET",
      url: `http://localhost:${port}/json`,
      timeoutMs: 5000,
      isAllowed: () => ++checked <= answers.length,
    }),
    (error) => {
      assert.ok(error instanceof StepInputError, String(error))
      assert.match(error.message, /localhost is a private or local address/)
      return true
    }
  )
  assert.ok(checked > answers.length)
})

test("this machine and other private addresses are refused by default", async () => {
  const refuse = async (url, pattern = /private or local address/) =>
    assert.rejects(
      httpRequest({ method: "GET", url, timeoutMs: 5000 }),
      (error) => {
        assert.ok(error instanceof StepInputError, `${url}: ${error}`)
        assert.match(error.message, pattern)
        return true
      }
    )
  await refuse(`${main.origin}/json`)
  await refuse(`http://localhost:${new URL(main.origin).port}/json`)
  await refuse("http://[::1]/")
  await refuse("http://2130706433/") // 127.0.0.1 written as one number
  await refuse("http://0x7f.1/")
  await refuse("http://169.254.169.254/latest/meta-data/")
  await refuse("http://10.0.0.1/admin")
  await refuse("ftp://example.com/file", /Only http and https/)
  await refuse("https://user:pass@example.com/", /Authorization header/)
  await refuse("not a url", /not a valid URL/)
  await refuse("http://nothing.invalid/", /could not be found/)
})
