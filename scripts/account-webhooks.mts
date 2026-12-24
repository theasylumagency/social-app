// One-shot. The timer supplies only DB access, the Zernio API key and the app origin.
// Never start the publishing worker or log provider responses, identifiers or credentials.
import { Pool } from "pg"
import { createZernioClient } from "../src/infrastructure/zernio/client"
import { readZernioEnvironment } from "../src/infrastructure/zernio/environment"
import { runAccountWebhookTick } from "../src/worker/account-webhooks"

async function main() {
  if (!process.env.DATABASE_URL || (process.env.SOCIAL_PUBLISHING_ENABLED ?? "false") !== "false") throw new Error()
  const client = createZernioClient(readZernioEnvironment(), {
    timeoutMs: 10_000,
    fetch: (input, init) => {
      if (!(input instanceof URL) || init?.method !== "GET" || !/^\/v2\/accounts\/[a-zA-Z0-9_-]+\/health$/.test(input.pathname)
          || input.search || input.hash || init.redirect !== "manual") throw new Error()
      return fetch(input, init)
    },
  })
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1,
    connectionTimeoutMillis: 5000, statement_timeout: 5000, lock_timeout: 3000 })
  pool.on("error", () => { process.exitCode = 1 })
  try {
    const counts = { processed: 0, ignored: 0, retry: 0, failed: 0 }
    const until = Date.now() + 35_000
    for (let i = 0; i < 20 && Date.now() < until; ++i) {
      const status = await runAccountWebhookTick(pool, client)
      if (status === "idle") break
      counts[status]++
    }
    console.log(`ACCOUNT_WEBHOOKS processed=${counts.processed} ignored=${counts.ignored} retry=${counts.retry} failed=${counts.failed}`)
    if (counts.failed) process.exitCode = 1
  } finally { await pool.end() }
}
main().catch(() => { console.error("ACCOUNT_WEBHOOKS_ERROR"); process.exitCode = 1 })
