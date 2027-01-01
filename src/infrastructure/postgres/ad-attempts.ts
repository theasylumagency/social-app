import { createHash, randomBytes } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import type { FBScope } from "../meta/facebook-types"

const digest = (value:string) => createHash("sha256").update(value).digest()
const adSession = (sessionId:string) => digest("ads_read:" + sessionId)
const validId = (id:string) => typeof id === "string" && id.length > 0 && id.length <= 256 && !id.includes("\0")
const numeric = (id:string) => typeof id === "string" && /^[1-9]\d{0,31}$/.test(id)
const validState = (state:string) => typeof state === "string" && /^ad_[\w-]{40}$/.test(state)

// Never construct a space here. An ads callback belongs to the verified member,
// live login and Page that already exist. Facebook bind/disconnect retire all
// pending attempts for the space, including these, under the same row lock.
const member = `FROM facebook_spaces f
  JOIN brands b ON b.id=f.brand_id
  JOIN workspaces w ON w.id=b.workspace_id AND w.owner_user_id=f.owner_id
  JOIN auth_user u ON u.id=w.owner_user_id
  JOIN auth_session s ON s."userId"=u.id
  WHERE f.owner_id=$1 AND f.expires_at IS NULL AND f.page IS NOT NULL
    AND u."emailVerified" AND s."expiresAt">clock_timestamp()
    AND sha256(convert_to('ads_read:'||s.id,'UTF8'))=$2
    AND NOT EXISTS (SELECT 1 FROM brand_profiles p WHERE p.brand_id=b.id AND p.archived)`

const pending = `a.state_hash=$3 AND a.session_hash=$2 AND a.phase='pending'
  AND a.expires_at>clock_timestamp() AND a.created_at>clock_timestamp()-interval '10 minutes'`

export class AdAttempts {
  constructor(private readonly pool:Pool) {}

  private async locked(scope:FBScope,pageId:string,businessId:string,
    work:(db:PoolClient,space:Buffer,session:Buffer)=>Promise<boolean>):Promise<boolean> {
    if (scope.review !== false || !validId(scope.sessionId) || !validId(scope.ownerId) ||
        !validId(scope.brandId) || !numeric(pageId) || !numeric(businessId)) return false
    const session = adSession(scope.sessionId)
    const db = await this.pool.connect()
    try {
      await db.query("BEGIN")
      const space = await db.query<{space:Buffer}>(`SELECT f.space ${member}
        AND f.brand_id=$3 AND f.page->>'id'=$4 AND f.page->>'businessId'=$5
        FOR SHARE OF b,w,u,s FOR UPDATE OF f`,[scope.ownerId,session,scope.brandId,pageId,businessId])
      const ok = space.rowCount===1 && !!space.rows[0] && await work(db,space.rows[0].space,session)
      await db.query(ok ? "COMMIT" : "ROLLBACK")
      return ok
    } catch (error) {
      await db.query("ROLLBACK")
      throw error
    } finally { db.release() }
  }

  async start(scope:FBScope,pageId:string,businessId:string):Promise<string> {
    const state = "ad_" + randomBytes(30).toString("base64url")
    const ok = await this.locked(scope,pageId,businessId,async(db,space,session)=>{
      // Only supersede this login's ads attempts. Keep the existing per-space
      // OAuth rate limit and roll back the supersession if the insert fails.
      await db.query(`DELETE FROM facebook_authorizations WHERE space=$1 AND session_hash=$2
        AND expires_at<=clock_timestamp() AND created_at<=clock_timestamp()-interval '10 minutes'`,[space,session])
      await db.query(`UPDATE facebook_authorizations SET phase='done'
        WHERE space=$1 AND session_hash=$2 AND phase='pending'`,[space,session])
      const created = await db.query(`INSERT INTO facebook_authorizations(space,session_hash,state_hash,phase)
        SELECT $1,$2,$3,'pending' WHERE (SELECT count(*) FROM facebook_authorizations
        WHERE space=$1 AND created_at>clock_timestamp()-interval '10 minutes')<10`,[space,session,digest(state)])
      return created.rowCount===1
    })
    if (!ok) throw new Error("Ad account authorization unavailable")
    return state
  }

  // Resolve identifies the callback destination only. No code exchange is
  // permitted until consume wins the single-use transition for that Page.
  async resolve(state:string,sessionId:string,ownerId:string):Promise<string|null> {
    if (!validState(state) || !validId(sessionId) || !validId(ownerId)) return null
    const result = await this.pool.query<{brand_id:string}>(`SELECT f.brand_id ${member}
      AND EXISTS (SELECT 1 FROM facebook_authorizations a WHERE a.space=f.space AND ${pending})`,
      [ownerId,adSession(sessionId),digest(state)])
    return result.rows[0]?.brand_id ?? null
  }

  async consume(scope:FBScope,state:string,pageId:string,businessId:string):Promise<boolean> {
    if (!validState(state)) return false
    return this.locked(scope,pageId,businessId,async(db,space,session)=>{
      const consumed = await db.query(`UPDATE facebook_authorizations a SET phase='done'
        WHERE a.space=$1 AND ${pending}`,[space,session,digest(state)])
      return consumed.rowCount===1
    })
  }
}
