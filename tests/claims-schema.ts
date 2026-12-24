import { readFile } from "node:fs/promises"
import type { Pool } from "pg"

/** The claims table and the one column set it reads, for tests that build only the billing tables. */
export async function addClaims(pool: Pool) {
  const sql = await readFile(new URL("../db/migrations/0038_short_study.sql", import.meta.url), "utf8")
  await pool.query("CREATE TABLE social_publishing_accounts(brand_id text,channel text,native_account_ref text,profile_url text)")
  await pool.query(sql.slice(sql.indexOf("CREATE TABLE brand_claims"), sql.indexOf("ALTER TABLE admin_actions DROP")))
}
