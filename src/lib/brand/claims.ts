import { createHmac } from "node:crypto"
import type { Pool, PoolClient } from "pg"

// One free study and one money-back guarantee per brand. The brand is its domain
// or its connected page, because an email address costs nothing to replace.
export type ClaimKind = "study" | "refund"
type Db = Pool | PoolClient

// Pages of many unrelated businesses share these hosts. They identify nobody.
const shared = /^(?:linktr\.ee|taplink\.(?:cc|at)|beacons\.ai|bio\.link|sites\.google\.com|google\.com|canva\.site|wixsite\.com|mymarket\.ge|myhome\.ge|ss\.ge)$/

export function siteHost(website: string): string {
  try {
    const host = new URL(/^https?:\/\//i.test(website) ? website : "https://" + website).hostname.toLowerCase().replace(/^www\./, "")
    return host.includes(".") && !shared.test(host) ? host : ""
  } catch { return "" }
}

function digest(value: string): string | null {
  const key = process.env.BETTER_AUTH_SECRET
  if (!key || key.length < 32) { console.warn("UNDA brand claims need the account secret"); return null }
  return createHmac("sha256", key).update("brand-claim:v1:" + value).digest("hex")
}
export function siteKey(website: string): string | null {
  const host = siteHost(website)
  return host ? digest("site:" + host) : null
}

async function workspaceKeys(db: Db, workspace: string): Promise<string[]> {
  const { rows } = await db.query<{ website: string | null; channel: string | null; account: string | null }>(`
    SELECT p.website,NULL AS channel,NULL AS account FROM brands b JOIN brand_profiles p ON p.brand_id=b.id WHERE b.workspace_id=$1 AND p.website<>''
    UNION SELECT NULL,a.channel,coalesce(a.native_account_ref,lower(a.profile_url)) FROM social_publishing_accounts a
      JOIN brands b ON b.id=a.brand_id WHERE b.workspace_id=$1 AND coalesce(a.native_account_ref,a.profile_url) IS NOT NULL`, [workspace])
  return [...new Set(rows.flatMap(r => (r.website ? siteKey(r.website) : digest("page:" + r.channel + ":" + r.account)) ?? []))]
}

const taken = "workspace_id IS DISTINCT FROM $1 AND released_at IS NULL"

/** Studies made before claims existed count too, unless an administrator has decided otherwise. */
export async function studyTaken(db: Db, workspace: string | null, website: string): Promise<boolean> {
  const key = siteKey(website), host = siteHost(website)
  if (!key) return false
  const { rows: [r] } = await db.query<{ taken: boolean }>(`SELECT
    EXISTS(SELECT 1 FROM brand_claims WHERE ${taken} AND kind='study' AND brand_key=$2)
    OR (NOT EXISTS(SELECT 1 FROM brand_claims WHERE kind='study' AND brand_key=$2)
      AND EXISTS(SELECT 1 FROM free_studies WHERE workspace_id IS DISTINCT FROM $1 AND input->>'website'=ANY($3))) AS taken`,
  [workspace, key, ["https://" + host + "/", "https://www." + host + "/"]])
  return r!.taken
}

/** Call inside the transaction that starts the study. False means another account was first. */
export async function claimStudy(db: PoolClient, workspace: string, website: string): Promise<boolean> {
  const key = siteKey(website)
  if (!key) return true
  if (await studyTaken(db, workspace, website)) return false
  await db.query(`INSERT INTO brand_claims(kind,brand_key,workspace_id) VALUES('study',$1,$2)
    ON CONFLICT(kind,brand_key,test) WHERE released_at IS NULL DO NOTHING`, [key, workspace])
  return !(await studyTaken(db, workspace, website))
}

export async function recordRefund(db: Db, workspace: string, test: boolean) {
  for (const key of await workspaceKeys(db, workspace)) await db.query(`INSERT INTO brand_claims(kind,brand_key,workspace_id,test)
    VALUES('refund',$1,$2,$3) ON CONFLICT(kind,brand_key,test) WHERE released_at IS NULL DO NOTHING`, [key, workspace, test])
}

/** Another account already had its money back for one of these brands. */
export async function guaranteeUsed(db: Db, workspace: string, test: boolean): Promise<boolean> {
  const keys = await workspaceKeys(db, workspace)
  return keys.length > 0 && !!(await db.query(`SELECT 1 FROM brand_claims WHERE ${taken} AND kind='refund'
    AND brand_key=ANY($2) AND (test=false OR $3) LIMIT 1`, [workspace, keys, test])).rowCount
}
export async function ownerGuaranteeUsed(db: Db, owner: string, test: boolean): Promise<boolean> {
  const { rows } = await db.query<{ id: string }>("SELECT id FROM workspaces WHERE owner_user_id=$1", [owner])
  return !!rows[0] && guaranteeUsed(db, rows[0].id, test)
}

/** The exception. A site studied before claims existed gets a released record, so the old study stops counting. */
export async function releaseSite(db: PoolClient, kind: ClaimKind, website: string): Promise<string | null> {
  const key = siteKey(website)
  if (!key) return null
  const released = await db.query("UPDATE brand_claims SET released_at=now() WHERE kind=$1 AND brand_key=$2 AND released_at IS NULL", [kind, key])
  if (!released.rowCount) {
    if (kind === "refund" || !(await studyTaken(db, null, website))) return null
    await db.query("INSERT INTO brand_claims(kind,brand_key,released_at) VALUES('study',$1,now())", [key])
  }
  return key
}
export async function releaseGuarantee(db: PoolClient, owner: string): Promise<boolean> {
  const { rows } = await db.query<{ id: string }>("SELECT id FROM workspaces WHERE owner_user_id=$1", [owner])
  if (!rows[0]) return false
  return !!(await db.query(`UPDATE brand_claims SET released_at=now() WHERE ${taken} AND kind='refund' AND brand_key=ANY($2)`,
    [rows[0].id, await workspaceKeys(db, rows[0].id)])).rowCount
}
