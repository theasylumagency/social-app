import { randomUUID } from "node:crypto"
import type { Pool } from "pg"

export type DirectUsage = { model: string; usage: unknown; ok: boolean }
const count = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0
const field = (value: unknown, key: string): unknown => value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined

/** For calls that leave no audit row of their own. All other stages are copied by
 *  database triggers (migration 0036). Accounting never interrupts the work itself. */
export async function recordDirectUsage(pool: Pool, owner: string, stage: "voice" | "site", { model, usage, ok }: DirectUsage) {
  try {
    const input = count(field(usage, "input_tokens")), output = count(field(usage, "output_tokens"))
    const seconds = Number(field(usage, "seconds")), details = field(usage, "input_tokens_details")
    const timed = Number.isFinite(seconds) && seconds > 0 && !input && !output
    await pool.query(`INSERT INTO model_usage(id,occurred_at,owner_id,stage,step,model,outcome,metered,input_tokens,cached_tokens,cache_write_tokens,output_tokens,audio_seconds)
      VALUES($1,now(),$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [randomUUID(), owner, stage, stage === "voice" ? "transcription" : "website_extraction",
      model.slice(0, 160), ok ? "ok" : "failed", timed || input > 0 || output > 0, input, count(field(details, "cached_tokens")),
      count(field(details, "cache_write_tokens")), output, timed ? seconds : null])
  } catch { console.warn("UNDA model usage was not recorded", { stage }) }
}
