// Runs once when the Next.js server starts.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Every page talks to Neon, Clerk, Liveblocks and Trigger.dev over HTTPS.
    // Node closes idle connections after 4 seconds, so a page load a few
    // seconds after the last one paid a fresh TLS handshake to each service
    // (about 2s to Neon from far away). Keep connections open for a minute.
    const { Agent, setGlobalDispatcher } = await import("undici")
    setGlobalDispatcher(
      new Agent({ keepAliveTimeout: 60_000, keepAliveMaxTimeout: 600_000 })
    )
  }
}
