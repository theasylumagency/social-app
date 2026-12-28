import { runOriginalTick } from "../src/worker/originals"
import { dispatchWeeklyVideo } from "../src/infrastructure/postgres/weekly-video-store"
import { setTimeout as sleep } from "node:timers/promises"
import { Pool } from "pg"
import { testOmniAccess } from "../src/infrastructure/omni"
import { runReelTick } from "../src/worker/reels"

async function serve(pool: Pool, owner: string) {
  const stop = new AbortController()
  const finish = () => stop.abort()
  process.on("SIGTERM", finish)
  process.on("SIGINT", finish)
  const wait = (ms: number) => sleep(ms, undefined, { signal: stop.signal }).catch(() => {})
  const beat = () => pool.query(
    `INSERT INTO reel_worker(owner_id,last_seen) VALUES ($1,now())
     ON CONFLICT(owner_id) DO UPDATE SET last_seen=excluded.last_seen`, [owner])
  // Keep the cabinet informed even during a long render. On shutdown, remove
  // availability immediately while allowing the current paid request to finish.
  await beat()
  async function heartbeat() {
    try {
      while (!stop.signal.aborted) {
        await wait(25_000)
        if (!stop.signal.aborted) await beat()
      }
    } catch {
      finish()
      console.error("Reel heartbeat failed")
      process.exitCode = 1
    } finally {
      await pool.query("DELETE FROM reel_worker WHERE owner_id=$1", [owner])
    }
  }
  // Private uploads run independently of long Omni renders. No Meta
  // credentials or social publication permissions are passed to this service.
  async function uploads() {
    while (!stop.signal.aborted) {
      await runOriginalTick(pool,owner).catch(()=>console.error("Private video processing deferred"))
      if (!stop.signal.aborted) await wait(4000)
    }
  }
  const processing = uploads()
  const availability = heartbeat().catch(() => { process.exitCode = 1 })
  try {
    while (!stop.signal.aborted) {
      await dispatchWeeklyVideo(pool, owner).catch(() => console.error("Weekly video dispatch deferred"))
      await runReelTick(pool, owner)
      if (!stop.signal.aborted) await wait(4_000)
    }
  } finally {
    finish()
    await Promise.all([availability,processing])
  }
}

async function main() {
  const { DATABASE_URL, UNDA_REEL_OWNER_ID: owner, BILLING_MODE, OPENAI_API_KEY, GEMINI_API_KEY } = process.env
  const args = process.argv.slice(2)
  if (!DATABASE_URL?.trim() || !owner?.trim() || owner !== owner.trim() ||
      BILLING_MODE !== "flitt-sandbox" || !OPENAI_API_KEY?.trim() || !GEMINI_API_KEY?.trim() ||
      (args.length && (args.length !== 1 || args[0] !== "--check"))) {
    throw Error("configuration")
  }
  if (args[0] === "--check") {
    if (!await testOmniAccess()) throw Error("metadata")
    console.log("OMNI_MODEL visible")
    return
  }
  const pool = new Pool({ connectionString: DATABASE_URL, max: 4, connectionTimeoutMillis: 10_000 })
  pool.on("error", () => console.error("Reel database connection interrupted"))
  try { await serve(pool, owner) }
  finally { await pool.end() }
}

try { await main() }
catch {
  console.error("Reel worker unavailable")
  process.exitCode = 1
}
