/** Release check of the free study on the real data. Read-only. No provider calls, names or addresses in logs. */
import { Pool } from "pg"
import { createElement as h } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { StudyView } from "../src/app/research/study-view"
import { getFreeStudy } from "../src/lib/brand/free-study"

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 5000,
  options: "-c default_transaction_read_only=on -c statement_timeout=10000" })
let stage = "connect"
try {
  if (!process.env.DATABASE_URL || (await pool.query("SHOW transaction_read_only")).rows[0]?.transaction_read_only !== "on") throw Error()
  stage = "reports"
  const { rows } = await pool.query<{ owner: string }>(`SELECT owner_id AS owner
    FROM free_studies WHERE status='ready' AND result IS NOT NULL ORDER BY created_at DESC LIMIT 25`)
  for (const { owner } of rows) {
    const study = await getFreeStudy(pool, owner)
    if (!study?.result) throw Error()
    for (const section of [undefined, "brand", "strategy", "week"] as const)
      if (!renderToStaticMarkup(h(StudyView, { study, ...(section ? { section } : {}) }))) throw Error()
  }
  stage = "ledger"
  await pool.query("SELECT search_calls FROM model_usage LIMIT 1")
  console.log("STUDY_DATA_OK", rows.length, "reports")
} catch {
  console.error("STUDY_DATA_FAILED", stage)
  process.exitCode = 1
} finally { await pool.end() }
