import { createHash, randomBytes, randomUUID } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import type { EncryptedConnectionContext } from "../../application/social-connections/connection-flow"
import { visualUuid } from "../../application/visuals/input"
import { readPageGrant } from "./facebook-store"
import { subscribed } from "../../lib/brand/access"
import type { FacebookPage } from "../meta/facebook"
import type { FBScope } from "../meta/facebook-types"
import type { InstagramAccount } from "../meta/instagram"
import { createConnectionContextCipher } from "../zernio/connection-context"

export type Job = {
  id:string; channel:"facebook"|"instagram"; destination_id:string; label:string
  kind:"image"|"carousel"|"reel"|"story"|"video_story"; caption:string; source_reel:string|null
  state:"draft"|"preparing"|"waiting"|"publishing"|"processing"|"published"|"unknown"|"failed"
  source_video?:string|null; ai_generated?:boolean; scheduled_at?:Date|null; schedule_revision?:string
  created_at:Date; approved_at:Date|null; updated_at:Date
  container_id:string|null; media_id:string|null; permalink:string|null
  results:Record<string,unknown>|null; measured_at:Date|null
}
type Draft = Pick<Job,"channel"|"destination_id"|"label"|"kind"|"caption"|"source_reel"|"source_video"> & {images:Buffer[]}
type Change = {revision?:string; container_id?:string; media_id?:string; permalink?:string}
type FileData = {bytes:Buffer; mime:string}
type Slot = {slot:number; link_key:string; child_id:string|null}
type Connection = {token:string; account:InstagramAccount}
type Operation<T> = (db:PoolClient, page:string|null)=>Promise<T>

const fields = "id,channel,destination_id,label,kind,caption,source_reel,source_video,ai_generated,scheduled_at,schedule_revision,state,created_at,approved_at,updated_at,container_id,media_id,permalink,results,measured_at"
const digest = (value:string|Buffer) => createHash("sha256").update(value).digest()
const numeric = (id:unknown):id is string => typeof id==="string" && /^[1-9]\d{0,31}$/.test(id)
const validSlot = (n:number) => Number.isInteger(n) && n>=0 && n<5
const fail = () => new Error("Channel operation unavailable")
const story = (kind:Job["kind"]) => kind==="story" || kind==="video_story"
const validAccount = (a:InstagramAccount) => numeric(a?.pageId) && numeric(a.id) && typeof a.username==="string" &&
  /^[A-Za-z0-9_.]{1,30}$/.test(a.username) && ["BUSINESS","MEDIA_CREATOR","UNKNOWN"].includes(a.accountType)

function instagramBinding(ids:[string,string],a:InstagramAccount){
  return JSON.stringify(["instagram.page.v1",...ids,a.pageId,a.id,a.username,a.accountType])
}

// Call only within an authorized operation that pinned the current Facebook Page.
// A research worker additionally pins the existing account and grant timestamp.
export async function readInstagramGrant(db:PoolClient,ids:[string,string],page:string|null,
    cipher:ReturnType<typeof createConnectionContextCipher>, expected?:{id:string;username:string;since:string}):Promise<Connection|null>{
  if(!page)return null
  const {rows}=await db.query<EncryptedConnectionContext & {account:InstagramAccount}>(`SELECT account,iv,ciphertext,tag
    FROM ig_trial_connections WHERE owner_id=$1 AND brand_id=$2 AND page_id=$3
    AND ($4::text IS NULL OR (account->>'id'=$4 AND extract(epoch FROM connected_at)::text=$5)) FOR SHARE`,
    [...ids,page,expected?.id??null,expected?.since??null])
  const row=rows[0]
  if(rows.length!==1||!row||!validAccount(row.account)||row.account.pageId!==page||
     (expected && (expected.id!==row.account.id || expected.username.toLowerCase()!==row.account.username.toLowerCase())))return null
  try{return {account:row.account,token:cipher.open(row,instagramBinding(ids,row.account))}}catch{return null}
}

// The Reel worker inserts an immutable movie once. Scope both the original
// movie and the private draft, including on the unauthenticated fetch path.
const selectFile = `SELECT coalesce(v.content,m.content,f.image) AS bytes,
  CASE WHEN j.source_reel IS NULL AND j.source_video IS NULL THEN 'image/jpeg' ELSE 'video/mp4' END AS mime
  FROM direct_channel_files f JOIN direct_channel_jobs j ON j.id=f.job_id
  LEFT JOIN reel_jobs r ON r.id=j.source_reel AND r.owner_id=j.owner_id AND r.brand_id=j.brand_id AND r.state='ready'
  LEFT JOIN reel_movies m ON m.job_id=r.id
  LEFT JOIN brand_videos v ON v.id=j.source_video AND v.owner_id=j.owner_id AND v.brand_id=j.brand_id`
const hasFile = `((j.source_reel IS NULL AND j.source_video IS NULL AND f.image IS NOT NULL)
  OR (j.source_video IS NOT NULL AND f.slot=0 AND f.image IS NULL AND v.id IS NOT NULL)
  OR (j.source_reel IS NOT NULL AND f.slot=0 AND f.image IS NULL AND m.job_id IS NOT NULL))`

export async function publicChannelFile(pool:Pool,key:string):Promise<FileData|null>{
  if(typeof key!=="string" || !/^[\w-]{43}$/.test(key))return null
  const result=await pool.query<FileData>(`${selectFile}
    JOIN brands b ON b.id=j.brand_id JOIN workspaces w ON w.id=b.workspace_id AND w.owner_user_id=j.owner_id
    JOIN auth_user u ON u.id=j.owner_id AND u."emailVerified"
    JOIN ig_trial_connections g ON g.owner_id=j.owner_id AND g.brand_id=j.brand_id AND g.account->>'id'=j.destination_id
    JOIN facebook_spaces s ON s.owner_id=j.owner_id AND s.brand_id=j.brand_id AND s.expires_at IS NULL
      AND s.page->>'id'=g.page_id AND g.account->>'pageId'=g.page_id
    WHERE f.link_key=$1 AND j.channel='instagram' AND j.state IN ('preparing','waiting') AND ${hasFile}
    AND j.approved_at<=clock_timestamp() AND j.approved_at>clock_timestamp()-interval '30 minutes'
    AND NOT EXISTS (SELECT 1 FROM brand_profiles p WHERE p.brand_id=b.id AND p.archived)`,[key])
  return result.rows[0]??null
}

export class ChannelStore {
  private readonly cipher
  private readonly scope:FBScope
  private readonly ids:[string,string]
  private receipt:Buffer|null=null
  private dispatch:{id:string;revision:string}|null=null

  constructor(private readonly pool:Pool,key:string,scope:FBScope,private readonly exclusive=false){
    this.cipher=createConnectionContextCipher(key)
    this.scope={...scope}
    this.ids=[scope.ownerId,scope.brandId]
  }

  // A worker can only continue one due, explicitly scheduled original. No
  // browser credentials are stored in the schedule, borrowed, or renewed.
  static forDelivery(pool:Pool,key:string,ownerId:string,brandId:string,id:string,revision:string) {
    if(!visualUuid(id)||!visualUuid(revision))throw fail()
    const store=new ChannelStore(pool,key,{ownerId,brandId,sessionId:"",review:false})
    store.dispatch={id,revision}
    const check=(value:string)=>{if(id!==value)throw fail()}
    const db:Pick<ChannelStore,"move"|"files"|"file"|"measure"|"child">={
      move:(job,from,to,changes)=>{check(job);return store.move(id,from,to,changes)},
      file:(job,slot)=>{check(job);return store.file(id,slot)},
      files:job=>{check(job);return store.files(id)},
      measure:async()=>{throw fail()},child:async()=>{throw fail()},
    }
    return {db,get:()=>store.get(id),connection:()=>store.connection(),
      page:()=>store.run(async client=>{
        const {rows}=await client.query<{space:Buffer;page:FacebookPage|null}>(`SELECT space,page FROM facebook_spaces
          WHERE owner_id=$1 AND brand_id=$2 AND expires_at IS NULL`,[ownerId,brandId])
        const entry=rows[0]
        return entry?readPageGrant(client,entry.space,entry.page,store.cipher):null
      })}
  }

  // Authenticate every operation, including callbacks and reads on an existing
  // instance. Serialize mutations per brand, never across network calls.
  private async run<T>(op:Operation<T>,write=false):Promise<T|null>{
    const {sessionId,review}=this.scope
    if(review!==false || ![...this.ids,this.dispatch?.id??sessionId].every(s=>typeof s==="string"&&s.length>0&&s.length<=256&&!s.includes("\0")))return null
    const db=await this.pool.connect()
    try{
      await db.query("BEGIN")
      const member=this.dispatch?await db.query(`SELECT b.id FROM brands b JOIN workspaces w ON w.id=b.workspace_id
        JOIN auth_user u ON u.id=w.owner_user_id JOIN direct_channel_jobs j ON j.owner_id=u.id AND j.brand_id=b.id
        WHERE u.id=$1 AND b.id=$2 AND j.id=$3 AND j.schedule_revision=$4 AND u."emailVerified"
        AND j.source_video IS NOT NULL AND j.scheduled_at<=clock_timestamp()
        AND j.state IN ('draft','preparing','waiting','publishing','processing')
        AND NOT EXISTS (SELECT 1 FROM brand_profiles p WHERE p.brand_id=b.id AND p.archived)
        FOR ${write?"NO KEY UPDATE":"SHARE"} OF b FOR SHARE OF w,u`,[...this.ids,this.dispatch.id,this.dispatch.revision])
        :await db.query(`SELECT b.id FROM brands b JOIN workspaces w ON w.id=b.workspace_id
        JOIN auth_user u ON u.id=w.owner_user_id JOIN auth_session a ON a."userId"=u.id
        WHERE u.id=$1 AND b.id=$2 AND a.id=$3 AND u."emailVerified" AND a."expiresAt">clock_timestamp()
        AND NOT EXISTS (SELECT 1 FROM brand_profiles p WHERE p.brand_id=b.id AND p.archived)
        FOR ${write?"NO KEY UPDATE":"SHARE"} OF b FOR SHARE OF w,u,a`,[...this.ids,sessionId])
      if(!member.rowCount||(this.dispatch&&!await subscribed(db,this.ids[0]))){await db.query("ROLLBACK");return null}
      const fb=await db.query<{page:string|null}>(`SELECT page->>'id' AS page FROM facebook_spaces
        WHERE owner_id=$1 AND brand_id=$2 AND expires_at IS NULL FOR SHARE`,this.ids)
      const result=await op(db,fb.rows[0]?.page??null)
      await db.query("COMMIT")
      return result
    }catch(error){
      await db.query("ROLLBACK")
      throw error
    }finally{db.release()}
  }

  async start(pageId:string):Promise<string>{
    if(!numeric(pageId))throw fail()
    this.receipt=null
    const state="ig_"+randomBytes(30).toString("base64url")
    const ok=await this.run(async(db,page)=>{
      if(page!==pageId)return false
      await db.query(`INSERT INTO ig_trial_attempts(owner_id,brand_id,session_id,page_id,state_hash)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(owner_id,brand_id) DO UPDATE SET session_id=$3,page_id=$4,
        state_hash=$5,created_at=clock_timestamp()`,[...this.ids,this.scope.sessionId,pageId,digest(state)])
      return true
    },true)
    if(!ok)throw fail()
    return state
  }

  async consume(state:string,pageId:string):Promise<boolean>{
    if(!numeric(pageId)||typeof state!=="string"||!/^ig_[\w-]{40}$/.test(state))return false
    // Rotate the digest to a one-use callback receipt. A later start() or
    // disconnect() invalidates even a callback currently exchanging its code.
    const receipt=randomBytes(32)
    const ok=await this.run(async(db,page)=>page===pageId&&(await db.query(`UPDATE ig_trial_attempts
      SET state_hash=$6 WHERE owner_id=$1 AND brand_id=$2 AND session_id=$3 AND page_id=$4 AND state_hash=$5
      AND created_at>clock_timestamp()-interval '10 minutes'`,[...this.ids,this.scope.sessionId,pageId,digest(state),receipt])).rowCount===1,true)
    if(ok)this.receipt=receipt
    return !!ok
  }

  async bind(token:string,account:InstagramAccount):Promise<void>{
    const receipt=this.receipt
    this.receipt=null
    if(!receipt||typeof token!=="string"||!/^[!-~]{1,8192}$/.test(token)||!validAccount(account))throw fail()
    const {pageId,id,username,accountType}=account
    const pinned={pageId,id,username,accountType}
    const ok=await this.run(async(db,page)=>{
      if(page!==pageId)return false
      if(this.exclusive){
        await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["direct.instagram:"+id])
        const conflict=await db.query(`SELECT 1 FROM ig_trial_connections WHERE
          (account->>'id'=$3 AND (owner_id<>$1 OR brand_id<>$2))
          OR (brand_id=$2 AND (owner_id<>$1 OR account->>'id'<>$3))
          UNION ALL SELECT 1 FROM social_publishing_accounts a JOIN social_provider_account_bindings b
          ON b.publishing_account_id=a.id AND b.brand_id=a.brand_id AND b.channel=a.channel
          WHERE a.channel='instagram' AND a.native_account_ref=$3 AND a.brand_id<>$2
          AND b.binding_status='active' AND b.connection_status='connected' LIMIT 1`,[...this.ids,id])
        if(conflict.rowCount)return false
      }
      const claim=await db.query(`DELETE FROM ig_trial_attempts WHERE owner_id=$1 AND brand_id=$2 AND session_id=$3
        AND page_id=$4 AND state_hash=$5 AND created_at>clock_timestamp()-interval '10 minutes'`,
        [...this.ids,this.scope.sessionId,pageId,receipt])
      if(!claim.rowCount)return false
      const {iv,ciphertext,tag}=this.cipher.seal(token,instagramBinding(this.ids,pinned))
      await db.query(`INSERT INTO ig_trial_connections(owner_id,brand_id,page_id,account,iv,ciphertext,tag)
        VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(owner_id,brand_id) DO UPDATE SET
        page_id=$3,account=$4,iv=$5,ciphertext=$6,tag=$7,connected_at=clock_timestamp()`,
        [...this.ids,pageId,pinned,iv,ciphertext,tag])
      return true
    },true)
    if(!ok)throw fail()
  }

  private async grant(db:PoolClient,page:string|null):Promise<Connection|null>{
    return readInstagramGrant(db,this.ids,page,this.cipher)
  }

  async connection():Promise<Connection|null>{
    return this.run((db,page)=>this.grant(db,page))
  }

  async disconnect():Promise<void>{
    this.receipt=null
    const ok=await this.run(async db=>{
      await db.query("DELETE FROM ig_trial_attempts WHERE owner_id=$1 AND brand_id=$2",this.ids)
      await db.query("DELETE FROM ig_trial_connections WHERE owner_id=$1 AND brand_id=$2",this.ids)
      return true
    },true)
    if(!ok)throw fail()
  }

  private async linked(db:PoolClient,page:string|null,job:Pick<Job,"channel"|"destination_id"|"kind">){
    if(job.channel==="facebook")return page===job.destination_id
    const ig=await this.grant(db,page)
    return ig?.account.id===job.destination_id && (!story(job.kind)||ig.account.accountType==="BUSINESS")
  }

  async draft(input:Draft):Promise<string>{
    const {channel,destination_id,label,kind,caption,source_reel,source_video=null,images}=input
    const video=kind==="reel"||kind==="video_story"
    if(!numeric(destination_id)||!["facebook","instagram"].includes(channel)||(channel==="facebook"&&kind!=="reel")
      ||!["image","carousel","story","reel","video_story"].includes(kind)||!Array.isArray(images)
      ||(video?!(source_video===null?visualUuid(source_reel):source_reel===null&&visualUuid(source_video))||images.length!==0
        :source_reel!==null||source_video!==null)
      ||(kind==="carousel" ? images.length<2||images.length>5 : !video&&images.length!==1)
      ||typeof label!=="string"||!label.trim()||label.length>500||label.includes("\0")
      ||typeof caption!=="string"||[...caption].length>2200||caption.includes("\0")||caption!==Buffer.from(caption).toString()
      ||(story(kind)&&caption!==""))throw fail()
    const snapshots=Array.from(images,image=>{
      if(!Buffer.isBuffer(image)||image.length>8388608||image[0]!==255||image[1]!==216||image[2]!==255)throw fail()
      return Buffer.from(image)
    })
    const id=await this.run(async(db,page)=>{
      if(!await this.linked(db,page,{channel,destination_id,kind}))throw fail()
      const hashes=snapshots.map(bytes=>digest(bytes).toString("hex"))
      let aiGenerated=true
      if(source_video){
        const movie=await db.query<{hash:string;ai_generated:boolean}>(`SELECT encode(sha256(content),'hex') AS hash,ai_generated
          FROM brand_videos WHERE owner_id=$1 AND brand_id=$2 AND id=$3 FOR SHARE`,[...this.ids,source_video])
        if(!movie.rows[0])throw fail()
        hashes.push(movie.rows[0].hash)
        aiGenerated=movie.rows[0].ai_generated
      }
      if(source_reel){
        const movie=await db.query<{hash:string}>(`SELECT encode(sha256(m.content),'hex') AS hash FROM reel_movies m
          JOIN reel_jobs r ON r.id=m.job_id WHERE r.owner_id=$1 AND r.brand_id=$2 AND r.id=$3 AND r.state='ready'`,
          [...this.ids,source_reel])
        if(!movie.rows[0])throw fail()
        hashes.push(movie.rows[0].hash)
      }
      // No random draft IDs, labels, link keys or filenames in the fingerprint.
      const fingerprint=digest(JSON.stringify([kind,caption,hashes]))
      const job=randomUUID()
      const saved=await db.query(`INSERT INTO direct_channel_jobs(owner_id,brand_id,id,channel,destination_id,
        label,kind,caption,source_reel,fingerprint,source_video,ai_generated) SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12
        WHERE (SELECT count(*) FROM direct_channel_jobs WHERE owner_id=$1 AND brand_id=$2
          AND created_at>clock_timestamp()-interval '1 hour')<25`,[...this.ids,job,channel,destination_id,label,kind,caption,source_reel,fingerprint,source_video,aiGenerated])
      if(!saved.rowCount)throw fail()
      for(let i=0;i<hashes.length;i++){
        await db.query("INSERT INTO direct_channel_files(job_id,slot,link_key,image) VALUES($1,$2,$3,$4)",
          [job,i,randomBytes(32).toString("base64url"),snapshots[i]??null])
      }
      return job
    },true)
    if(!id)throw fail()
    return id
  }

  async list():Promise<Job[]>{
    // Pending schedules always remain reachable for cancellation.
    return await this.run(async db=>(await db.query<Job>(`WITH recent AS (
      SELECT id FROM direct_channel_jobs WHERE owner_id=$1 AND brand_id=$2
        ORDER BY created_at DESC,id DESC LIMIT 30
      ) SELECT ${fields} FROM direct_channel_jobs WHERE owner_id=$1 AND brand_id=$2 AND
        (id IN (SELECT id FROM recent) OR (state='draft' AND scheduled_at IS NOT NULL))
      ORDER BY CASE WHEN state='draft' THEN scheduled_at END ASC NULLS LAST,created_at DESC,id DESC`,this.ids)).rows)??[]
  }

  private async job(db:PoolClient,id:string):Promise<Job|null>{
    return (await db.query<Job>(`SELECT ${fields} FROM direct_channel_jobs
      WHERE owner_id=$1 AND brand_id=$2 AND id=$3`,[...this.ids,id])).rows[0]??null
  }

  async get(id:string):Promise<Job|null>{
    if(!visualUuid(id))return null
    return this.run(db=>this.job(db,id))
  }

  async file(id:string,slot:number):Promise<FileData|null>{
    if(!visualUuid(id)||!validSlot(slot))return null
    return this.run(async db=>(await db.query<FileData>(`${selectFile} WHERE j.owner_id=$1 AND j.brand_id=$2
      AND j.id=$3 AND f.slot=$4 AND ${hasFile}`,[...this.ids,id,slot])).rows[0]??null)
  }

  // Internal only. Do not include bearer links in browser-visible jobs.
  async files(id:string):Promise<Slot[]>{
    if(!visualUuid(id))return []
    return await this.run(async db=>(await db.query<Slot>(`SELECT f.slot,f.link_key,f.child_id FROM direct_channel_files f
      JOIN direct_channel_jobs j ON j.id=f.job_id WHERE j.owner_id=$1 AND j.brand_id=$2 AND j.id=$3
      ORDER BY f.slot`,[...this.ids,id])).rows)??[]
  }

  async child(id:string,slot:number,container:string):Promise<void>{
    if(!visualUuid(id)||!validSlot(slot)||!numeric(container))throw fail()
    const ok=await this.run(async(db,page)=>{
      const job=await this.job(db,id)
      if(!job||job.kind!=="carousel"||job.state!=="preparing"||!await this.linked(db,page,job))return false
      return (await db.query(`UPDATE direct_channel_files SET child_id=$3 WHERE job_id=$1 AND slot=$2 AND child_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM direct_channel_files WHERE job_id=$1 AND child_id=$3)`,[id,slot,container])).rowCount===1
    },true)
    if(!ok)throw fail()
  }

  async schedule(id:string,revision:string,at:Date|null):Promise<boolean>{
    if(this.dispatch||!visualUuid(id)||!visualUuid(revision)||(at&&!Number.isFinite(at.getTime())))return false
    try{
      return !!await this.run(async(db,page)=>{
        const job=await this.job(db,id)
        if(!job?.source_video||job.state!=="draft"||job.schedule_revision!==revision||
            (at?(job.scheduled_at||!await this.linked(db,page,job)):!job.scheduled_at))return false
        // Reserve the fingerprint before sending, but do not open a public
        // link. approved_at starts the short IG fetch window only at dispatch.
        const result=await db.query(`UPDATE direct_channel_jobs SET scheduled_at=$5,next_check_at=$5,
          updated_at=clock_timestamp(),schedule_revision=gen_random_uuid()
          WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND state='draft' AND schedule_revision=$4
          AND ($5::timestamptz IS NULL OR $5 BETWEEN clock_timestamp()+interval '1 minute'
          AND clock_timestamp()+interval '30 days')`,[...this.ids,id,revision,at])
        return result.rowCount===1
      },true)
    }catch(error){
      if((error as {code?:string})?.code==="23505")return false
      throw error
    }
  }

  async move(id:string,from:Job["state"],to:Job["state"],changes:Change={}):Promise<boolean>{
    if(!visualUuid(id))return false
    const {container_id,media_id,permalink}=changes
    try{
      return !!await this.run(async(db,page)=>{
        const j=await this.job(db,id)
        if(!j||j.state!==from||!allowed(j,to,{...changes})||!await this.linked(db,page,j))return false
        if(from==="draft"&&j.source_video&&j.schedule_revision!==changes.revision)return false
        if(j.scheduled_at&&to!=="published"&&to!=="failed"&&to!=="unknown"&&
            (!this.dispatch||this.dispatch.revision!==j.schedule_revision))return false
        if(j.kind==="carousel"&&to==="waiting"){
          const children=await db.query(`SELECT 1 FROM direct_channel_files WHERE job_id=$1
            HAVING count(*) BETWEEN 2 AND 5 AND count(DISTINCT child_id)=count(*)`,[id])
          if(!children.rowCount)return false
        }
        // The partial unique index also catches concurrent approvals of two
        // separately saved copies of the same content for the same destination.
        const moved=await db.query(`UPDATE direct_channel_jobs SET state=$5,updated_at=clock_timestamp(),
          approved_at=coalesce(approved_at,clock_timestamp()),container_id=coalesce(container_id,$6),
          media_id=coalesce(media_id,$7),permalink=coalesce(permalink,$8)
          WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND state=$4
          AND ($5<>'preparing' OR container_id IS NULL)
          AND ($4<>'draft' OR scheduled_at IS NULL OR scheduled_at>clock_timestamp()-interval '15 minutes')
          AND ($4<>'waiting' OR scheduled_at IS NULL OR $5<>'publishing' OR approved_at>clock_timestamp()-interval '30 minutes')`,
          [...this.ids,id,from,to,container_id??null,media_id??null,permalink??null])
        return moved.rowCount===1
      },true)
    }catch(error){
      if((error as {code?:string})?.code==="23505")return false
      throw error
    }
  }

  async measure(id:string,results:object):Promise<void>{
    if(!visualUuid(id)||!results||Array.isArray(results))throw fail()
    const values:Record<string,unknown>={}
    for(const [name,value] of Object.entries(results)){
      if(name==="permalink"){
        if(value!==null&&(typeof value!=="string"||!/^https:\/\/(?:www\.)?instagram\.com\/(?:(?:p|reel|tv)\/[\w-]{1,100}|stories\/[\w.]{1,30}\/\d{1,32})\/?$/.test(value)))throw fail()
      }else if(!["likes","comments","shares","reach","views","saved","reactions"].includes(name)
        ||(value!==null&&(!Number.isSafeInteger(value)||value<0)))throw fail()
      values[name]=value
    }
    if(!Object.keys(values).length)throw fail()
    const ok=await this.run(async(db,page)=>{
      const j=await this.job(db,id)
      if(!j||j.state!=="published"||!await this.linked(db,page,j))return false
      if(values.permalink&&j.channel!=="instagram")return false
      const saved=await db.query(`WITH changed AS (
        UPDATE direct_channel_jobs SET measured_at=clock_timestamp(),results=$4,permalink=coalesce($5,permalink)
        WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND state='published' RETURNING id,measured_at,results
      ) INSERT INTO direct_channel_measures(job_id,measured_at,results) SELECT id,measured_at,results FROM changed`,
      [...this.ids,id,values,values.permalink??null])
      return saved.rowCount===1
    },true)
    if(!ok)throw fail()
  }
}

function allowed(job:Job,to:Job["state"],changes:Change):boolean{
  const {state:from,channel,kind}=job
  const {container_id,media_id,permalink}=changes
  const ig=channel==="instagram"
  if(container_id!==undefined&&(!ig||to!=="waiting"||!numeric(container_id)||job.container_id))return false
  if(media_id!==undefined&&(to!==(ig?"published":"publishing")||!numeric(media_id)||job.media_id))return false
  if(permalink!==undefined&&(ig||to!=="published"||permalink!=="https://www.facebook.com/reel/"+job.media_id+"/"))return false
  if(from==="draft")return to==="preparing"
  if(from==="preparing"){
    if(to==="failed"||to==="unknown")return true
    if(ig)return to==="waiting"&&(kind==="carousel"||!!container_id)
    return to==="publishing"&&!!media_id
  }
  if(from==="waiting"&&ig){
    if(to==="unknown"||to==="failed")return true
    if(to==="preparing")return kind==="carousel"&&job.container_id===null
    return to==="publishing"&&!!job.container_id
  }
  if(from==="publishing"){
    if(to==="failed"||to==="unknown")return true
    return ig?to==="published"&&!!media_id:to==="processing"&&!!job.media_id
  }
  if(!ig&&(from==="processing"||from==="unknown"))return to==="failed"||to==="published"&&!!job.media_id
  return false
}
