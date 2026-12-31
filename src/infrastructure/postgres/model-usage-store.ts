import { randomUUID } from "node:crypto"
import type { Pool } from "pg"

export type DirectUsage = { model: string; usage: unknown; ok: boolean }
const count = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0
const field = (value: unknown, key: string): unknown => value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined

// Direct website and intake calls use the same receipt validation as SQL
// triggers. Only the counters, never the prompt or answer, reach the ledger.
function cacheReceipt(usage: unknown) {
  const details = field(usage, "input_tokens_details")
  const ttl = field(details, "cache_write_tokens_details")
  return JSON.stringify({
    input_tokens: field(usage, "input_tokens"),
    input_tokens_details: {
      cached_tokens: field(details, "cached_tokens"), cache_write_tokens: field(details, "cache_write_tokens"),
      ...(ttl === undefined ? {} : { cache_write_tokens_details: {
        ttl_30m_tokens: field(ttl, "ttl_30m_tokens"), ttl_12h_tokens: field(ttl, "ttl_12h_tokens"),
      } }),
    },
  })
}

/** For calls that leave no audit row of their own. All other stages are copied by
 *  database triggers (migration 0036). Accounting never interrupts the work itself. */
export async function recordDirectUsage(pool: Pool, owner: string, stage: "voice" | "site", { model, usage, ok }: DirectUsage) {
  try {
    const input = count(field(usage, "input_tokens")), output = count(field(usage, "output_tokens"))
    const seconds = Number(field(usage, "seconds")), details = field(usage, "input_tokens_details")
    const timed = Number.isFinite(seconds) && seconds > 0 && !input && !output
    await pool.query(`INSERT INTO model_usage(id,occurred_at,owner_id,stage,step,model,outcome,metered,input_tokens,cached_tokens,cache_write_tokens,output_tokens,audio_seconds,cache_write_12h_tokens)
      VALUES($1,now(),$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,reported_cache_12h($13::jsonb))`, [randomUUID(), owner, stage, stage === "voice" ? "transcription" : "website_extraction",
      model.slice(0, 160), ok ? "ok" : "failed", timed || input > 0 || output > 0, input, count(field(details, "cached_tokens")),
      count(field(details, "cache_write_tokens")), output, timed ? seconds : null, cacheReceipt(usage)])
  } catch { console.warn("UNDA model usage was not recorded", { stage }) }
}

// Count attempts before the short extraction request, including concurrent
// application instances. Nothing here creates a free study or touches admission.
// The lock is held for two small indexed counts, never during provider I/O.
export async function intakeMeter(pool: Pool, owner: string, model: string) {
  const limit = process.env.UNDA_STUDY_DAILY_LIMIT ?? ""
  const id = randomUUID()
  const db = await pool.connect()
  try {
    await db.query("BEGIN")
    await db.query("SET LOCAL lock_timeout='1s'")
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('UNDA:study:intake',0))")
    const { rowCount } = await db.query(`INSERT INTO model_usage(id,occurred_at,owner_id,stage,step,model,outcome,free_study,metered)
      SELECT $1,now(),$2,'study','intake',left($3,160),'failed',true,false
      WHERE NOT EXISTS (SELECT 1 FROM study_daily_totals WHERE day=(now() AT TIME ZONE 'Asia/Tbilisi')::date AND admitted >= $4::bigint)
        AND (SELECT count(*) FROM model_usage WHERE owner_id=$2 AND stage='study' AND step='intake'
          AND occurred_at>now()-interval '24 hours')<6
        AND (SELECT count(*) FROM model_usage WHERE stage='study' AND step='intake'
          AND occurred_at>now()-interval '1 minute')<30`,
      [id, owner, model, /^[1-9][0-9]{0,8}$/.test(limit) ? Number(limit) : null])
    await db.query("COMMIT")
    if (!rowCount) return
  } catch (error) {
    await db.query("ROLLBACK")
    throw error
  } finally {
    db.release()
  }
  return async ({ usage, validationErrors }: { usage: unknown; validationErrors: string[] }) => {
    const input = count(field(usage, "input_tokens")), output = count(field(usage, "output_tokens"))
    const details = field(usage, "input_tokens_details")
    try {
      await pool.query(`UPDATE model_usage SET outcome=model_outcome($3::jsonb),metered=$4,
        input_tokens=$5,cached_tokens=$6,cache_write_tokens=$7,output_tokens=$8,cache_write_12h_tokens=reported_cache_12h($9::jsonb)
        WHERE id=$1 AND owner_id=$2 AND stage='study' AND step='intake'`,
        [id, owner, JSON.stringify(validationErrors), input > 0 || output > 0, input, count(field(details, "cached_tokens")),
          count(field(details, "cache_write_tokens")), output, cacheReceipt(usage)])
    } catch { console.warn("UNDA intake metering unavailable") }
  }
}
