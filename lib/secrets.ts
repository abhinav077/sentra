import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"

// Encrypts small secrets (saved passwords, webhook URLs) before they go into
// the database. AES-256-GCM with a random IV per value; the stored text is
// "v1:<iv>:<auth tag>:<ciphertext>", each part base64url.
//
// ENCRYPTION_KEY is 32 random bytes, base64-encoded:
//   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
// The Trigger.dev worker needs it too. Changing it makes saved secrets unreadable.

function key() {
  const raw = process.env.ENCRYPTION_KEY
  if (!raw) throw new Error("ENCRYPTION_KEY is not configured")
  const bytes = Buffer.from(raw, "base64")
  if (bytes.length !== 32) {
    throw new Error("ENCRYPTION_KEY must be 32 bytes, base64-encoded")
  }
  return bytes
}

export function encryptSecret(plain: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", key(), iv)
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()])
  return ["v1", iv, cipher.getAuthTag(), data]
    .map((part) =>
      typeof part === "string" ? part : part.toString("base64url")
    )
    .join(":")
}

export function decryptSecret(stored: string) {
  const [version, iv, tag, data] = stored.split(":")
  if (version !== "v1" || !iv || !tag || data === undefined) {
    throw new Error("The stored secret isn't in a known format")
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key(),
    Buffer.from(iv, "base64url")
  )
  decipher.setAuthTag(Buffer.from(tag, "base64url"))
  return Buffer.concat([
    decipher.update(Buffer.from(data, "base64url")),
    decipher.final(),
  ]).toString("utf8")
}

// A URL-safe random token for webhook and share links.
export function randomToken(bytes = 24) {
  return randomBytes(bytes).toString("base64url")
}
