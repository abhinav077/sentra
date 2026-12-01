import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import test from "node:test"

process.env.ENCRYPTION_KEY = randomBytes(32).toString("base64")
const { decryptSecret, encryptSecret, randomToken } = await import(
  "../lib/secrets.ts"
)

test("a secret survives a round trip and is not stored in the clear", () => {
  const stored = encryptSecret("hunter2 ✓")
  assert.match(stored, /^v1:/)
  assert.ok(!stored.includes("hunter2"))
  assert.equal(decryptSecret(stored), "hunter2 ✓")
})

test("the same secret encrypts differently each time", () => {
  assert.notEqual(encryptSecret("same"), encryptSecret("same"))
})

test("a tampered or foreign value is rejected", () => {
  const stored = encryptSecret("secret")
  const parts = stored.split(":")
  parts[3] = Buffer.from("other").toString("base64url")
  assert.throws(() => decryptSecret(parts.join(":")))
  assert.throws(() => decryptSecret("plain text"))
})

test("a different key can't read the secret", () => {
  const stored = encryptSecret("secret")
  process.env.ENCRYPTION_KEY = randomBytes(32).toString("base64")
  assert.throws(() => decryptSecret(stored))
})

test("random tokens are URL-safe and unique", () => {
  const token = randomToken()
  assert.match(token, /^[A-Za-z0-9_-]{32}$/)
  assert.notEqual(token, randomToken())
})
