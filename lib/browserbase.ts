import "server-only"

import Browserbase from "@browserbasehq/sdk"

let client: Browserbase | undefined

export function getBrowserbase() {
  const apiKey = process.env.BROWSERBASE_API_KEY
  if (!apiKey) throw new Error("BROWSERBASE_API_KEY is not configured")
  client ??= new Browserbase({ apiKey })
  return client
}
