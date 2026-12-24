import { createHash, randomBytes } from "node:crypto"
import type { Pool } from "pg"
import type { EncryptedConnectionContext } from "../../application/social-connections/connection-flow"
import { createConnectionContextCipher } from "../zernio/connection-context"

export type TrialScope = { readonly ownerId: string; readonly brandId: string; readonly sessionId: string }

const digest = (s: string) => createHash("sha256").update(s).digest()
const randomId = () => randomBytes(32).toString("base64url")
const validId = (s: string) => typeof s === "string" && /^[A-Za-z0-9_-]{43}$/.test(s)
const part = (s: string) => typeof s === "string" && s.length > 0 && s.length <= 256 && !s.includes("\0")
const valid = (s: TrialScope) => part(s.ownerId) && part(s.brandId) && part(s.sessionId)
const context = (s: TrialScope, id: string) =>
  JSON.stringify(["meta.trial.v1", s.ownerId, s.brandId, digest(s.sessionId).toString("hex"), id])

// $1 and $2 are always the verified user's id and the hash of the initiating
// Better Auth session id. No session token is read or passed to this store.
const access = `SELECT b.id FROM workspaces w JOIN brands b ON b.workspace_id=w.id
  JOIN auth_user u ON u.id=w.owner_user_id JOIN auth_session s ON s."userId"=u.id
  WHERE w.owner_user_id=$1 AND u."emailVerified" AND s."expiresAt">clock_timestamp()
    AND sha256(convert_to(s.id,'UTF8'))=$2
    AND NOT EXISTS (SELECT 1 FROM brand_profiles p WHERE p.brand_id=b.id AND p.archived)`

export class MetaTrialStore {
  private readonly cipher
  // This receipt lives only for the initial callback request. No state needs
  // to survive in process memory between requests, even with multiple replicas.
  private readonly receipts = new WeakMap<TrialScope, Buffer>()

  constructor(private readonly pool: Pool, key: string) {
    this.cipher = createConnectionContextCipher(key)
  }

  async purge(): Promise<number> {
    const tokens = await this.pool.query("DELETE FROM meta_trial_selections WHERE expires_at<=now()")
    // Preserve an attempt for the full 10-minute rate window and for up to
    // one minute of exchange + five minutes of selection after a late callback.
    const states = await this.pool.query(`DELETE FROM meta_trial_attempts
      WHERE created_at<=now()-interval '10 minutes'
      AND (consumed_at IS NULL OR consumed_at<=now()-interval '6 minutes')`)
    return (tokens.rowCount ?? 0) + (states.rowCount ?? 0)
  }

  async start(scope: TrialScope): Promise<string> {
    if (!valid(scope)) throw new Error("Invalid Meta trial")
    await this.purge()
    const { ownerId, sessionId, brandId } = scope
    const args = [ownerId, digest(sessionId), brandId]
    const c = await this.pool.connect()
    try {
      await c.query("BEGIN")
      // Serialize starts across brands of this owner without touching their data.
      if (!(await c.query(access + " AND b.id=$3 FOR UPDATE OF w", args)).rowCount) throw new Error("Invalid Meta trial")
      const state = randomId()
      const result = await c.query(`INSERT INTO meta_trial_attempts(owner_id,session_hash,brand_id,state_hash)
        SELECT $1,$2,$3,$4 WHERE (SELECT count(*) FROM meta_trial_attempts
          WHERE owner_id=$1 AND created_at>clock_timestamp()-interval '10 minutes') < 6`, [...args, digest(state)])
      if (!result.rowCount) throw new Error("Meta trial rate limited")
      await c.query("COMMIT")
      return state
    } catch (e) { await c.query("ROLLBACK"); throw e }
    finally { c.release() }
  }

  async consume(ownerId: string, sessionId: string, state: string): Promise<TrialScope | null> {
    if (!part(ownerId) || !part(sessionId) || !validId(state)) return null
    const hash = digest(state)
    const { rows } = await this.pool.query<{ brand_id: string }>(`UPDATE meta_trial_attempts a SET consumed_at=clock_timestamp()
      WHERE a.owner_id=$1 AND a.session_hash=$2 AND a.state_hash=$3 AND a.consumed_at IS NULL
        AND a.created_at>clock_timestamp()-interval '10 minutes'
        AND EXISTS (${access} AND b.id=a.brand_id) RETURNING a.brand_id`, [ownerId, digest(sessionId), hash])
    if (!rows[0]) return null
    const scope = Object.freeze({ ownerId, sessionId, brandId: rows[0].brand_id })
    this.receipts.set(scope, hash)
    return scope
  }

  /** Called exactly once with the object returned by consume, in the same callback request. */
  async save(scope: TrialScope, token: string): Promise<string> {
    const hash = this.receipts.get(scope)
    this.receipts.delete(scope)
    if (!hash || typeof token !== "string" || !/^[!-~]{1,8192}$/.test(token)) throw new Error("Invalid Meta trial")
    const id = randomId()
    const { ciphertext, iv, tag } = this.cipher.seal(token, context(scope, id))
    const result = await this.pool.query(`INSERT INTO meta_trial_selections(id_hash,state_hash,ciphertext,iv,tag)
      SELECT $5,a.state_hash,$6,$7,$8 FROM meta_trial_attempts a
      WHERE a.owner_id=$1 AND a.session_hash=$2 AND a.brand_id=$3 AND a.state_hash=$4
        AND a.consumed_at>clock_timestamp()-interval '1 minute'
        AND EXISTS (${access} AND b.id=a.brand_id)`,
    [scope.ownerId, digest(scope.sessionId), scope.brandId, hash, digest(id), ciphertext, iv, tag])
    if (!result.rowCount) throw new Error("Invalid Meta trial")
    return id
  }

  async peek(scope: TrialScope, id: string): Promise<string | null> {
    return this.read(scope, id, false)
  }

  async take(scope: TrialScope, id: string): Promise<string | null> {
    return this.read(scope, id, true)
  }

  private async read(scope: TrialScope, id: string, take: boolean): Promise<string | null> {
    if (!valid(scope) || !validId(id)) return null
    const filter = `WHERE t.id_hash=$4 AND t.expires_at>clock_timestamp()
      AND EXISTS (SELECT 1 FROM meta_trial_attempts a WHERE a.state_hash=t.state_hash AND a.owner_id=$1
        AND a.session_hash=$2 AND a.brand_id=$3 AND EXISTS (${access} AND b.id=a.brand_id))`
    const sql = take ? `DELETE FROM meta_trial_selections t ${filter} RETURNING ciphertext,iv,tag`
      : `SELECT ciphertext,iv,tag FROM meta_trial_selections t ${filter}`
    const { rows } = await this.pool.query<EncryptedConnectionContext>(sql, [
      scope.ownerId, digest(scope.sessionId), scope.brandId, digest(id),
    ])
    if (!rows[0]) return null
    try { return this.cipher.open(rows[0], context(scope, id)) } catch { return null }
  }
}
