import { createHash, randomBytes, randomUUID } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import type { FBScope } from "../meta/facebook-types"
import type { AdAccount } from "../meta/ad-accounts"
import type { AudienceEvidence } from "../meta/audience-research"
import { readAudienceRequest, type AudienceRequest } from "../../application/team/audience-research"

type Selection = Omit<AdAccount,"businessName">
export type AdConnection = Selection & {
  businessId:string
  status:1
  revision:string
  connectedAt:string
  research?:AudienceRequest
}

const digest = (value:string) => createHash("sha256").update(value).digest()
const adSession = (sessionId:string) => digest("ads_read:" + sessionId)
const validId = (id:string) => typeof id === "string" && id.length > 0 && id.length <= 256 && !id.includes("\0")
const numeric = (id:string) => typeof id === "string" && /^[1-9]\d{0,31}$/.test(id)
const validState = (state:string) => typeof state === "string" && /^ad_[\w-]{40}$/.test(state)
const validManagementState = (state:string) => typeof state === "string" && /^am_[\w-]{40}$/.test(state)
const validAudienceState = (state:string) => typeof state === "string" && /^ar_[\w-]{40}$/.test(state)
const validNonce = (value:string) => typeof value === "string" && /^[\w-]{43}$/.test(value)
const validRevision = (value:string) => typeof value === "string" &&
  /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(value)
const validScope = (scope:FBScope,pageId:string,businessId:string) => scope.review === false &&
  validId(scope.sessionId) && validId(scope.ownerId) && validId(scope.brandId) && numeric(pageId) && numeric(businessId)
const validAccount = (account:Selection,businessId:string) => account?.businessId===businessId &&
  numeric(account.id) && account.status===1 &&
  typeof account.name==="string" && !!account.name.trim() && account.name.length<=300 && !/\p{Cc}/u.test(account.name) &&
  typeof account.currency==="string" && /^[A-Z]{3}$/.test(account.currency) &&
  typeof account.timezone==="string" && /^[A-Za-z0-9_+./-]{1,128}$/.test(account.timezone)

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

const pending = `a.ad_attempt AND a.session_hash=$2 AND a.phase='pending'
  AND a.expires_at>clock_timestamp() AND a.created_at>clock_timestamp()-interval '10 minutes'`

// The callback carries only random bytes. A management probe is tied to the
// exact link, even when the same account is later selected again. The server
// supplies a digest of the state, never the original state or a Meta token.
const managementHash = `sha256($3::bytea || convert_to(':' || c.account_id || ':' || c.revision::text,'UTF8'))`
// Bind consent to the exact server-issued question, country and groups. Replaced
// plans and concurrent replies invalidate pending callbacks, even on the same link.
const researchHash = `sha256($3::bytea || convert_to(':research:' || c.account_id || ':' ||
  c.revision::text || ':' || c.audience_research::text,'UTF8'))`

const pageFilter = `AND f.brand_id=$3 AND f.page->>'id'=$4 AND f.page->>'businessId'=$5`
const invalidate = `UPDATE facebook_authorizations SET phase='done'
  WHERE space=$1 AND ad_attempt AND phase<>'done'`

export class AdAttempts {
  constructor(private readonly pool:Pool) {}

  private async locked(scope:FBScope,pageId:string,businessId:string,
    work:(db:PoolClient,space:Buffer,session:Buffer)=>Promise<boolean>):Promise<boolean> {
    if (!validScope(scope,pageId,businessId)) return false
    const session = adSession(scope.sessionId)
    const db = await this.pool.connect()
    try {
      await db.query("BEGIN")
      const space = await db.query<{space:Buffer}>(`SELECT f.space ${member} ${pageFilter}
        FOR SHARE OF b,w,u,s FOR UPDATE OF f`,[scope.ownerId,session,scope.brandId,pageId,businessId])
      const ok = space.rowCount===1 && !!space.rows[0] && await work(db,space.rows[0].space,session)
      await db.query(ok ? "COMMIT" : "ROLLBACK")
      return ok
    } catch (error) {
      await db.query("ROLLBACK")
      throw error
    } finally { db.release() }
  }

  private async begin(db:PoolClient,space:Buffer,session:Buffer,hash:Buffer):Promise<boolean> {
    // Only supersede this login's ads attempts. Keep the existing per-space
    // OAuth rate limit and roll back the supersession if the insert fails.
    await db.query(`DELETE FROM facebook_authorizations WHERE space=$1 AND session_hash=$2
      AND expires_at<=clock_timestamp() AND created_at<=clock_timestamp()-interval '10 minutes'`,[space,session])
    await db.query(`${invalidate} AND session_hash=$2`,[space,session])
    const created = await db.query(`INSERT INTO facebook_authorizations(space,session_hash,state_hash,phase,ad_attempt)
      SELECT $1,$2,$3,'pending',true WHERE (SELECT count(*) FROM facebook_authorizations
      WHERE space=$1 AND created_at>clock_timestamp()-interval '10 minutes')<10`,[space,session,hash])
    return created.rowCount===1
  }

  async start(scope:FBScope,pageId:string,businessId:string):Promise<string> {
    const state = "ad_" + randomBytes(30).toString("base64url")
    const ok = await this.locked(scope,pageId,businessId,(db,space,session)=>this.begin(db,space,session,digest(state)))
    if (!ok) throw new Error("Ad account authorization unavailable")
    return state
  }

  // Resolve identifies the callback destination only. No code exchange is
  // permitted until consume wins the single-use transition for that Page.
  async resolve(state:string,sessionId:string,ownerId:string):Promise<string|null> {
    const linkedHash=validManagementState(state)?managementHash:validAudienceState(state)?researchHash:null
    if ((!linkedHash && !validState(state)) || !validId(sessionId) || !validId(ownerId)) return null
    const match=linkedHash?`a.state_hash=(SELECT ${linkedHash} FROM ad_connections c
      WHERE c.space=f.space AND c.page_id=f.page->>'id' AND c.business_id=f.page->>'businessId' AND c.status=1)`:"a.state_hash=$3"
    const result = await this.pool.query<{brand_id:string}>(`SELECT f.brand_id ${member}
      AND EXISTS (SELECT 1 FROM facebook_authorizations a WHERE a.space=f.space AND ${pending} AND ${match})`,
      [ownerId,adSession(sessionId),digest(state)])
    return result.rows[0]?.brand_id ?? null
  }

  private async exchange(db:PoolClient,space:Buffer,session:Buffer,hash:Buffer):Promise<boolean> {
    const consumed = await db.query(`UPDATE facebook_authorizations a
      SET phase='exchanging',expires_at=clock_timestamp()+interval '1 minute'
      WHERE a.space=$1 AND a.state_hash=$3 AND ${pending}`,[space,session,hash])
    return consumed.rowCount===1
  }

  async consume(scope:FBScope,state:string,pageId:string,businessId:string):Promise<boolean> {
    if (!validState(state)) return false
    return this.locked(scope,pageId,businessId,(db,space,session)=>this.exchange(db,space,session,digest(state)))
  }

  private async linkedStep(scope:FBScope,state:string,pageId:string,businessId:string,
    accountId:string,revision:string,step:"begin"|"exchange"|"finish",
    research?:{request:AudienceRequest|undefined;evidence?:AudienceEvidence|undefined}):Promise<boolean> {
    if (!(research?validAudienceState(state):validManagementState(state)) || !numeric(accountId) || !validRevision(revision)) return false
    return this.locked(scope,pageId,businessId,async(db,space,session)=>{
      const request=research?readAudienceRequest(research.request):null
      if(research&&!request)return false
      const result = await db.query<{hash:Buffer}>(`SELECT ${request?researchHash:managementHash} AS hash FROM ad_connections c
        WHERE c.space=$1 AND c.account_id=$2 AND c.revision=$4 AND c.page_id=$5 AND c.business_id=$6 AND c.status=1
        ${request?"AND c.audience_research=$7::jsonb FOR UPDATE OF c":"FOR SHARE OF c"}`,
        [space,accountId,digest(state),revision,pageId,businessId,...(request?[JSON.stringify(request)]:[])])
      const hash=result.rows[0]?.hash
      if (!hash) return false
      if (step==="begin") return this.begin(db,space,session,hash)
      if (step==="exchange") return this.exchange(db,space,session,hash)
      // No offer, link change or durable credential. Commit the observation and
      // consume this attempt in a single transaction after the remote reads.
      const finished = await db.query(`UPDATE facebook_authorizations SET phase='done'
        WHERE space=$1 AND session_hash=$2 AND state_hash=$3 AND ad_attempt AND phase='exchanging'
          AND expires_at>clock_timestamp()`,[space,session,hash])
      if(finished.rowCount!==1)return false
      if(request&&research?.evidence){
        const replacement={...request,evidence:research.evidence}
        delete replacement.review
        const updated=readAudienceRequest(replacement)
        if(!updated?.evidence)return false
        const saved=await db.query("UPDATE ad_connections SET audience_research=$2::jsonb WHERE space=$1",
          [space,JSON.stringify(updated)])
        return saved.rowCount===1
      }
      return true
    })
  }

  async startManagement(scope:FBScope,pageId:string,businessId:string,accountId:string,revision:string):Promise<string|null> {
    const state="am_"+randomBytes(30).toString("base64url")
    return await this.linkedStep(scope,state,pageId,businessId,accountId,revision,"begin")?state:null
  }

  consumeManagement(scope:FBScope,state:string,pageId:string,businessId:string,accountId:string,revision:string):Promise<boolean> {
    return this.linkedStep(scope,state,pageId,businessId,accountId,revision,"exchange")
  }

  finishManagement(scope:FBScope,state:string,pageId:string,businessId:string,accountId:string,revision:string):Promise<boolean> {
    return this.linkedStep(scope,state,pageId,businessId,accountId,revision,"finish")
  }

  async startAudience(scope:FBScope,pageId:string,businessId:string,link:AdConnection) {
    const state="ar_"+randomBytes(30).toString("base64url")
    return await this.linkedStep(scope,state,pageId,businessId,link.id,link.revision,"begin",{request:link.research})?state:null
  }

  consumeAudience(scope:FBScope,state:string,pageId:string,businessId:string,link:AdConnection) {
    return this.linkedStep(scope,state,pageId,businessId,link.id,link.revision,"exchange",{request:link.research})
  }

  finishAudience(scope:FBScope,state:string,pageId:string,businessId:string,link:AdConnection,evidence?:AudienceEvidence) {
    return this.linkedStep(scope,state,pageId,businessId,link.id,link.revision,"finish",{request:link.research,evidence})
  }

  // Rotate the consumed callback to an independent selection nonce. The web
  // layer authenticates the candidates together with this nonce. No account
  // list, profile credential or raw nonce is written to the database.
  async offer(scope:FBScope,pageId:string,businessId:string,state:string):Promise<string|null> {
    if (!validState(state)) return null
    const nonce = randomBytes(32).toString("base64url")
    const ok = await this.locked(scope,pageId,businessId,async(db,space,session)=>{
      const offered = await db.query(`UPDATE facebook_authorizations
        SET phase='binding',state_hash=$4,expires_at=clock_timestamp()+interval '3 minutes'
        WHERE space=$1 AND session_hash=$2 AND state_hash=$3 AND ad_attempt
          AND phase='exchanging' AND expires_at>clock_timestamp()`,[space,session,digest(state),digest(nonce)])
      return offered.rowCount===1
    })
    return ok?nonce:null
  }

  async connection(scope:FBScope,pageId:string,businessId:string):Promise<AdConnection|null> {
    if (!validScope(scope,pageId,businessId)) return null
    const result = await this.pool.query<Omit<AdConnection,"connectedAt"|"research">&{connectedAt:Date;observation:unknown}>(`
      SELECT account_id AS id,name,currency,timezone,status,business_id AS "businessId",revision,connected_at AS "connectedAt",
        audience_research AS observation
      FROM ad_connections WHERE page_id=$4 AND business_id=$5
        AND space IN (SELECT f.space ${member} ${pageFilter})`,[scope.ownerId,adSession(scope.sessionId),scope.brandId,pageId,businessId])
    const row=result.rows[0]
    if(!row)return null
    const {observation,connectedAt,...link}=row
    const research=readAudienceRequest(observation)
    return {...link,connectedAt:connectedAt.toISOString(),...(research?{research}:{})}
  }

  private async claim(scope:FBScope,pageId:string,businessId:string,nonce:string,
    change?:(db:PoolClient,space:Buffer)=>Promise<boolean>):Promise<boolean> {
    if (!validNonce(nonce)) return false
    return this.locked(scope,pageId,businessId,async(db,space,session)=>{
      const claim = await db.query(`UPDATE facebook_authorizations SET phase='done'
        WHERE space=$1 AND session_hash=$2 AND state_hash=$3 AND ad_attempt
          AND phase='binding' AND expires_at>clock_timestamp()`,[space,session,digest(nonce)])
      if (claim.rowCount!==1) return false
      if (!change) return true
      if (!await change(db,space)) return false
      await db.query(invalidate,[space])
      return true
    })
  }

  cancel(scope:FBScope,pageId:string,businessId:string,nonce:string) {
    return this.claim(scope,pageId,businessId,nonce)
  }

  async bind(scope:FBScope,pageId:string,businessId:string,nonce:string,account:Selection):Promise<boolean> {
    if (!validAccount(account,businessId)) return false
    return this.claim(scope,pageId,businessId,nonce,async(db,space)=>{
      const saved = await db.query(`INSERT INTO ad_connections
        (space,page_id,business_id,account_id,name,currency,timezone,status,revision)
        VALUES ($1,$2,$3,$4,$5,$6,$7,1,$8) ON CONFLICT (space) DO NOTHING`,
        [space,pageId,businessId,account.id,account.name,account.currency,account.timezone,randomUUID()])
      return saved.rowCount===1
    })
  }

  async recheck(scope:FBScope,pageId:string,businessId:string,nonce:string,revision:string,account:Selection):Promise<boolean> {
    if (!validRevision(revision) || !validAccount(account,businessId)) return false
    return this.claim(scope,pageId,businessId,nonce,async(db,space)=>{
      const updated = await db.query(`UPDATE ad_connections SET name=$6,currency=$7,timezone=$8,connected_at=clock_timestamp()
        WHERE space=$1 AND page_id=$2 AND business_id=$3 AND account_id=$4 AND revision=$5`,
        [space,pageId,businessId,account.id,revision,account.name,account.currency,account.timezone])
      return updated.rowCount===1
    })
  }

  async disconnect(scope:FBScope,pageId:string,businessId:string,revision:string):Promise<boolean> {
    if (!validRevision(revision)) return false
    return this.locked(scope,pageId,businessId,async(db,space)=>{
      const removed = await db.query(`DELETE FROM ad_connections
        WHERE space=$1 AND page_id=$2 AND business_id=$3 AND revision=$4`,[space,pageId,businessId,revision])
      if (removed.rowCount!==1) return false
      await db.query(invalidate,[space])
      return true
    })
  }
}
