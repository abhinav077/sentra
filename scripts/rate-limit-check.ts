// Concurrency check for the Postgres rate limiter (lib/rate-limit.ts).
// Sends many requests at the same moment against a small limit, through the
// real countRequest and the real database, and checks that exactly `limit`
// get through. If the count were read and written in separate steps, more
// would slip past.
//
//   npx tsx --env-file=.env.local scripts/rate-limit-check.ts           # 40 requests, limit 10
//   npx tsx --env-file=.env.local scripts/rate-limit-check.ts 100 25    # 100 requests, limit 25
//
// It uses its own counter row and deletes it at the end. The result is
// printed and saved to scripts/results/rate-limit-<time>.json.
import { randomBytes } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"

import { eq } from "drizzle-orm"

import { db } from "@/lib/db"
import { rateLimits } from "@/lib/db/schema"
import { countRequest } from "@/lib/rate-limit"

const requests = Number(process.argv[2] ?? 40)
const limit = Number(process.argv[3] ?? 10)
const rule = { limit, windowSeconds: 60 }
const key = `check:${randomBytes(6).toString("hex")}`

async function main() {
  const startedAt = Date.now()
  const results = await Promise.all(
    Array.from({ length: requests }, () => countRequest(key, rule))
  )
  const ms = Date.now() - startedAt

  const passed = results.filter((result) => result.ok).length
  const refused = requests - passed
  const [row] = await db
    .select({ count: rateLimits.count })
    .from(rateLimits)
    .where(eq(rateLimits.key, key))
  await db.delete(rateLimits).where(eq(rateLimits.key, key))

  const ok = passed === limit && row?.count === requests
  const summary = {
    requests,
    limit,
    passed,
    refused,
    counted: row?.count ?? null,
    ms,
    ok,
    at: new Date().toISOString(),
  }

  console.log(
    `${requests} requests at once, limit ${limit}: ${passed} passed, ` +
      `${refused} refused, counter reached ${row?.count} (${ms} ms).`
  )
  console.log(ok ? "OK: exactly the limit got through." : "FAILED")

  mkdirSync("scripts/results", { recursive: true })
  const file = `scripts/results/rate-limit-${Date.now()}.json`
  writeFileSync(file, JSON.stringify(summary, null, 2) + "\n")
  console.log(`Saved ${file}`)

  if (!ok) process.exit(1)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
