import { createHash, randomBytes, randomUUID } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import type { EncryptedConnectionContext } from "../../application/social-connections/connection-flow"
import { visualUuid } from "../../application/visuals/input"
import { scheduleSeconds, undaLink, type FacebookPage, type FacebookResult } from "../meta/facebook"
import type { FBCard, FBConnection, FBDraftOptions, FBPhoto, FBPost, FBScope, FBStorage } from "../meta/facebook-types"
import { createConnectionContextCipher } from "../zernio/connection-context"

const digest = (value:string) => createHash("sha256").update(value).digest()
const reviewSpace = (sessionId:string) => digest(JSON.stringify(["facebook.review",sessionId]))
const spaceId = (s:FBScope) => s.review ? reviewSpace(s.sessionId) : digest(JSON.stringify(["facebook.member",s.ownerId,s.brandId]))
const part = (value:string) => typeof value==="string" && value.length>0 && value.length<=256 && !value.includes("\0")
const reviewId = (value:string) => typeof value==="string" && /^[a-f0-9]{64}$/.test(value)
const valid = (s:FBScope) => s.review === true
  ? s.ownerId==="review" && s.brandId==="review" && reviewId(s.sessionId)
  : s.review === false && part(s.ownerId) && part(s.sessionId) && part(s.brandId)
const validId = (id:string) => typeof id==="string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)
const numeric = (id:string) => typeof id==="string" && /^[1-9]\d{0,31}$/.test(id)
const credential = (token:string) => typeof token==="string" && /^[!-~]{1,8192}$/.test(token)
const selectionAAD = (s:FBScope,key:string) =>
  JSON.stringify(["facebook.choice.v1",spaceId(s).toString("hex"),digest(s.sessionId).toString("hex"),key])
const pageAAD = (space:Buffer,p:FacebookPage) =>
  JSON.stringify(["facebook.page.v1",space.toString("hex"),p.businessId,p.businessName,p.id,p.name])
const clear = "choice_hash=NULL,ciphertext=NULL,iv=NULL,tag=NULL"
const fail = () => new Error("Facebook operation unavailable")
const validImage = (image:string) => typeof image==="string" && /^[\w-]{43}$/.test(image)
const validReceipt = (postId:string|null) => typeof postId==="string" && /^[1-9]\d{0,31}_[1-9]\d{0,31}$/.test(postId)

function snapshot(photo:FBPhoto){
  if(!(photo?.bytes instanceof Uint8Array)||!photo.bytes.length||photo.bytes.length>4000000)throw fail()
  const {mime}=photo
  const bytes=Buffer.from(photo.bytes)
  const jpeg=mime==="image/jpeg"&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255
  const png=mime==="image/png"&&[137,80,78,71,13,10,26,10].every((x,i)=>bytes[i]===x)
  if(!jpeg&&!png)throw fail()
  return {bytes,mime}
}

function cardSnapshots(cards:FBDraftOptions["cards"]){
  if(cards===undefined)return []
  if(!Array.isArray(cards)||cards.length<2||cards.length>5)throw fail()
  return Array.from(cards,({title,link,photo})=>{
    if(typeof title!=="string"||!title.trim()||/\p{Cc}/u.test(title)||Array.from(title).length>70||
      title!==Buffer.from(title).toString("utf8")||!undaLink(link)||link!==Buffer.from(link).toString("utf8"))throw fail()
    return {card:{title,link,image:randomBytes(32).toString("base64url")},...snapshot(photo)}
  })
}

function selectedVisuals(ids:string[]|undefined,photoCount:number){
  if(ids===undefined)return []
  if(!Array.isArray(ids)||ids.length>photoCount)throw fail()
  const normalized=Array.from(ids,id=>{
    if(!visualUuid(id))throw fail()
    return id.toLowerCase()
  })
  if(new Set(normalized).size!==normalized.length)throw fail()
  return normalized
}

// Recheck the current asset owners inside the same transaction as the draft.
// Any missing/foreign input must roll back even the successfully copied photos.
async function attachVisuals(db:PoolClient,s:FBScope,ids:string[]){
  const owned=await db.query<{workspace_id:string}>(`SELECT g.workspace_id FROM visual_generations g
    JOIN visual_assets a ON a.generation_id=g.id
    JOIN brands b ON b.id=g.brand_id AND b.workspace_id=g.workspace_id
    JOIN workspaces w ON w.id=g.workspace_id
    WHERE w.owner_user_id=$1 AND b.id=$2 AND g.status='succeeded' AND g.id=ANY($3::uuid[])
      AND NOT EXISTS (SELECT 1 FROM brand_profiles p WHERE p.brand_id=b.id AND p.archived)
    ORDER BY g.id FOR UPDATE OF g FOR SHARE OF a`,[s.ownerId,s.brandId,ids])
  if(owned.rowCount!==ids.length||!owned.rows[0])throw fail()
  await db.query(`UPDATE visual_generations g SET metadata=g.metadata ||
      jsonb_build_object('firstAttachedAt',now(),'firstAttachedBrandId',g.brand_id)
    WHERE g.workspace_id=$1 AND g.brand_id=$2 AND g.status='succeeded'
      AND g.id=ANY($3::uuid[]) AND NOT (g.metadata ? 'firstAttachedAt')`,
    [owned.rows[0].workspace_id,s.brandId,ids])
}

// Only projections without credentials or binary payloads may be returned for post lists.
// An interrupted in-flight call remains in doubt until reconciled. It is never retried.
const postFields = `id,message,page,photo IS NOT NULL AS photo,photo_story AS story,cards,
  scheduled_at AS "scheduledAt",published_at AS "publishedAt",
  CASE WHEN status='sending' AND claimed_at<=clock_timestamp()-interval '3 minutes'
    THEN 'unknown' ELSE status END AS status,post_id AS "postId",result,
  measured_at AS "measuredAt",created_at AS "createdAt"`
type PostRow = Omit<FBPost,"createdAt"|"measuredAt"|"scheduledAt"|"publishedAt"|"cards"|"story"> &
  {createdAt:Date;measuredAt:Date|null;scheduledAt:Date|null;publishedAt:Date|null;cards:FBCard[]|null;story:boolean}
const postView = ({cards,scheduledAt,publishedAt,story,createdAt,measuredAt,...r}:PostRow):FBPost => ({
  ...r,createdAt:createdAt.toISOString(),measuredAt:measuredAt?.toISOString()??null,
  ...(story?{story}:{}),...(publishedAt?{publishedAt:publishedAt.toISOString()}:{}),
  ...(cards?{cards}:{}),...(scheduledAt?{scheduledAt:scheduledAt.toISOString()}:{})
})
type Operation<T> = (db:PoolClient,space:Buffer,page:FacebookPage|null)=>Promise<T>

export class FacebookStore implements FBStorage {
  private readonly cipher
  // A callback or selection handler can finish only its own successful, one-use
  // transition. Between requests PostgreSQL owns all state. No token in receipts.
  private readonly exchanges = new WeakMap<FBScope,Buffer>()
  private readonly bindings = new WeakMap<FBScope,Buffer>()

  constructor(private readonly pool:Pool,key:string,private readonly exclusive=false) {
    this.cipher=createConnectionContextCipher(key)
  }

  async purge():Promise<void>{
    await this.pool.query("DELETE FROM facebook_spaces WHERE expires_at<=clock_timestamp()")
    await this.pool.query(`UPDATE facebook_authorizations SET phase='done',${clear}
      WHERE phase='selecting' AND expires_at<=clock_timestamp()`)
    await this.pool.query(`DELETE FROM facebook_authorizations WHERE created_at<=clock_timestamp()-interval '10 minutes'
      AND (phase='done' OR expires_at<=clock_timestamp())`)
  }

  async clearReview(sessionId:string):Promise<void>{
    if(!reviewId(sessionId))return
    await this.pool.query("DELETE FROM facebook_spaces WHERE space=$1 AND expires_at IS NOT NULL",[reviewSpace(sessionId)])
  }

  // Member grants follow the owner and brand, never a particular browser.
  // Authorization attempts additionally bind to the exact initiating session.
  // Reviewer sessions are authenticated by the independent reviewer login.
  private async run<T>(s:FBScope,op:Operation<T>,create=false):Promise<T|null>{
    if(!valid(s))return null
    const db=await this.pool.connect()
    const id=spaceId(s)
    try{
      await db.query("BEGIN")
      if(!s.review){
        const member=await db.query(`SELECT b.id FROM brands b JOIN workspaces w ON w.id=b.workspace_id
          JOIN auth_user u ON u.id=w.owner_user_id JOIN auth_session a ON a."userId"=u.id
          WHERE b.id=$1 AND u.id=$2 AND u."emailVerified" AND a."expiresAt">clock_timestamp()
          AND sha256(convert_to(a.id,'UTF8'))=$3 AND NOT EXISTS
          (SELECT 1 FROM brand_profiles p WHERE p.brand_id=b.id AND p.archived)
          FOR SHARE OF b,w,u,a`,[s.brandId,s.ownerId,digest(s.sessionId)])
        if(!member.rowCount){await db.query("ROLLBACK"); return null}
      }
      const args=[id,s.review?null:s.ownerId,s.review?null:s.brandId]
      if(create)await db.query(`INSERT INTO facebook_spaces(space,owner_id,brand_id,expires_at)
          VALUES ($1,$2,$3,CASE WHEN $4 THEN clock_timestamp()+interval '1 hour' END)
          ON CONFLICT(space) DO NOTHING`,[...args,s.review])
      const row=await db.query<{page:FacebookPage|null}>(`SELECT page FROM facebook_spaces WHERE space=$1
        AND owner_id IS NOT DISTINCT FROM $2 AND brand_id IS NOT DISTINCT FROM $3
        AND (expires_at IS NULL OR expires_at>clock_timestamp()) FOR UPDATE`,args)
      if(!row.rows[0]){await db.query("ROLLBACK");return null}
      const result=await op(db,id,row.rows[0].page)
      await db.query("COMMIT")
      return result
    }catch(error){
      await db.query("ROLLBACK")
      throw error
    }finally{db.release()}
  }

  async start(s:FBScope):Promise<string>{
    if(!valid(s))throw fail()
    await this.purge()
    const state="fb_"+randomBytes(30).toString("base64url")
    const created=await this.run(s,async(db,space)=>{
      const session=digest(s.sessionId)
      await db.query(`UPDATE facebook_authorizations SET phase='done',${clear}
        WHERE space=$1 AND session_hash=$2 AND phase<>'done'`,[space,session])
      const r=await db.query(`INSERT INTO facebook_authorizations(space,state_hash,session_hash,phase)
        SELECT $1,$2,$3,'pending' WHERE (SELECT count(*) FROM facebook_authorizations
        WHERE space=$1 AND created_at>clock_timestamp()-interval '10 minutes')<10`,[space,digest(state),session])
      if(!r.rowCount)throw new Error("Facebook authorization rate limited")
      return true
    },true)
    if(!created)throw fail()
    return state
  }

  async consume(s:FBScope,state:string):Promise<boolean>{
    this.exchanges.delete(s)
    if(typeof state!=="string"||!/^fb_[\w-]{40}$/.test(state))return false
    const hash=digest(state)
    const consumed=await this.run(s,async(db,space)=>(await db.query(`UPDATE facebook_authorizations
      SET phase='exchanging',expires_at=clock_timestamp()+interval '1 minute'
      WHERE space=$1 AND session_hash=$2 AND state_hash=$3 AND phase='pending' AND expires_at>clock_timestamp()`,
      [space,digest(s.sessionId),hash])).rowCount===1)
    if(consumed)this.exchanges.set(s,hash)
    return !!consumed
  }

  async select(s:FBScope,userToken:string):Promise<string>{
    const hash=this.exchanges.get(s)
    this.exchanges.delete(s)
    if(!hash||!credential(userToken))throw fail()
    const key=randomBytes(32).toString("base64url")
    const {iv,tag,ciphertext}=this.cipher.seal(userToken,selectionAAD(s,key))
    const ok=await this.run(s,async(db,space)=>(await db.query(`UPDATE facebook_authorizations
      SET phase='selecting',expires_at=clock_timestamp()+interval '5 minutes',choice_hash=$4,iv=$5,tag=$6,ciphertext=$7
      WHERE space=$1 AND session_hash=$2 AND state_hash=$3 AND phase='exchanging' AND expires_at>clock_timestamp()`,
      [space,digest(s.sessionId),hash,digest(key),iv,tag,ciphertext])).rowCount===1)
    if(!ok)throw fail()
    return key
  }

  async peek(s:FBScope,key:string){return this.readChoice(s,key,false)}
  async take(s:FBScope,key:string){return this.readChoice(s,key,true)}
  private async readChoice(s:FBScope,key:string,take:boolean):Promise<string|null>{
    if(take)this.bindings.delete(s)
    if(typeof key!=="string"||!/^[\w-]{43}$/.test(key))return null
    const selected=await this.run(s,async(db,space)=>{
      const match=await db.query<EncryptedConnectionContext & {state_hash:Buffer}>(`SELECT state_hash,iv,tag,ciphertext
        FROM facebook_authorizations WHERE space=$1 AND session_hash=$2 AND choice_hash=$3
        AND phase='selecting' AND expires_at>clock_timestamp() FOR UPDATE`,[space,digest(s.sessionId),digest(key)])
      const row=match.rows[0]
      if(!row)return null
      if(take)await db.query(`UPDATE facebook_authorizations SET phase='binding',${clear},
        expires_at=clock_timestamp()+interval '1 minute' WHERE state_hash=$1`,[row.state_hash])
      return row
    })
    if(!selected)return null
    try{
      const token=this.cipher.open(selected,selectionAAD(s,key))
      if(take)this.bindings.set(s,selected.state_hash)
      return token
    }catch{return null}
  }

  async bind(s:FBScope,connection:FBConnection):Promise<void>{
    const hash=this.bindings.get(s)
    this.bindings.delete(s)
    const {page:p,token}=connection
    if(!hash||!credential(token)||!numeric(p.id)||!numeric(p.businessId)||
      ![p.name,p.businessName].every(v=>typeof v==="string"&&v.trim()&&v.length<=500&&!v.includes("\0")))throw fail()
    const page={id:p.id,name:p.name,businessId:p.businessId,businessName:p.businessName}
    const ok=await this.run(s,async(db,space,current)=>{
      if(this.exclusive){
        // Only renew the original destination. A switch requires disconnect.
        if(current&&(current.id!==p.id||current.businessId!==p.businessId))return false
        await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["direct.facebook:"+p.id])
        const conflict=await db.query(`SELECT 1 FROM facebook_spaces WHERE space<>$1 AND page->>'id'=$2
          AND (expires_at IS NULL OR expires_at>clock_timestamp())
          UNION ALL SELECT 1 FROM social_publishing_accounts a JOIN social_provider_account_bindings b
          ON b.publishing_account_id=a.id AND b.brand_id=a.brand_id AND b.channel=a.channel
          WHERE a.channel='facebook' AND a.native_account_ref=$2 AND a.brand_id IS DISTINCT FROM $3
          AND b.binding_status='active' AND b.connection_status='connected' LIMIT 1`,[space,p.id,s.review?null:s.brandId])
        if(conflict.rowCount)return false
      }
      const receipt=await db.query(`SELECT 1 FROM facebook_authorizations WHERE space=$1 AND session_hash=$2
        AND state_hash=$3 AND phase='binding' AND expires_at>clock_timestamp() FOR UPDATE`,[space,digest(s.sessionId),hash])
      if(!receipt.rowCount)return false
      const {ciphertext,iv,tag}=this.cipher.seal(token,pageAAD(space,page))
      await db.query("UPDATE facebook_spaces SET page=$2,ciphertext=$3,iv=$4,tag=$5 WHERE space=$1",[space,page,ciphertext,iv,tag])
      await db.query(`UPDATE facebook_authorizations SET phase='done',${clear} WHERE space=$1 AND phase<>'done'`,[space])
      return true
    })
    if(!ok)throw fail()
  }

  async connection(s:FBScope):Promise<FBConnection|null>{
    return this.run(s,(db,space,page)=>readPageGrant(db,space,page,this.cipher))
  }

  async disconnect(s:FBScope,pageId:string):Promise<boolean>{
    return !!await this.run(s,async(db,space,page)=>{
      if(!page||page.id!==pageId)return false
      await db.query("UPDATE facebook_spaces SET page=NULL,ciphertext=NULL,iv=NULL,tag=NULL WHERE space=$1",[space])
      await db.query(`UPDATE facebook_authorizations SET phase='done',${clear} WHERE space=$1 AND phase<>'done'`,[space])
      return true
    })
  }

  async draft(s:FBScope,pageId:string,message:string,photo:FBPhoto|null,options:FBDraftOptions={}):Promise<FBPost>{
    const {story=false}=options
    if(typeof story!=="boolean")throw fail()
    if(story){
      if(s.review||message!==""||photo?.mime!=="image/jpeg"||options.cards!==undefined||options.scheduledAt!==undefined)throw fail()
    }else if(typeof message!=="string"||!message.trim()||message.includes("\0")||Array.from(message).length>5000||
      message!==Buffer.from(message).toString("utf8"))throw fail()
    if(s.review&&(options.cards!==undefined||options.scheduledAt!==undefined||options.visualIds!==undefined))throw fail()
    if(photo!==null&&options.cards!==undefined)throw fail()
    if(options.scheduledAt!==undefined)scheduleSeconds(options.scheduledAt)
    const scheduledAt=options.scheduledAt??null
    const single=photo===null?null:snapshot(photo)
    const media=cardSnapshots(options.cards)
    const visualIds=selectedVisuals(options.visualIds,single?1:media.length)
    // Preserve legacy hashes exactly. Random image IDs and the requested time
    // must never let an otherwise identical second approval through.
    const fingerprint=createHash("sha256").update(JSON.stringify(
      story?["facebook.photo_story.v1",message,single?.mime]:[message,single?.mime??null]))
    if(single)fingerprint.update(single.bytes)
    if(media.length)fingerprint.update(JSON.stringify(media.map(({card,mime,bytes})=>
      [card.title,new URL(card.link).href,mime,createHash("sha256").update(bytes).digest("hex")])))
    const result=await this.run(s,async(db,space,page)=>{
      if(!page||page.id!==pageId)return null
      const inserted=await db.query<PostRow>(`INSERT INTO facebook_posts(id,space,page,message,photo,mime,content_hash,cards,scheduled_at,photo_story)
        SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10 WHERE (SELECT count(*) FROM facebook_posts
          WHERE space=$2 AND created_at>clock_timestamp()-interval '1 hour') < 25 RETURNING ${postFields}`,
        [randomUUID(),space,page,message,single?.bytes??null,single?.mime??null,fingerprint.digest(),
          media.length?JSON.stringify(media.map(({card})=>card)):null,scheduledAt,story])
      if(!inserted.rows[0])throw new Error("Facebook draft rate limited")
      for(const {card,bytes,mime} of media){
        await db.query("INSERT INTO facebook_card_media(image,post,photo,mime) VALUES ($1,$2,$3,$4)",
          [card.image,inserted.rows[0].id,bytes,mime])
      }
      if(visualIds.length)await attachVisuals(db,s,visualIds)
      return postView(inserted.rows[0])
    })
    if(!result)throw fail()
    return result
  }

  async list(s:FBScope):Promise<FBPost[]>{
    return await this.run(s,async(db,space)=>(await db.query<PostRow>(`SELECT ${postFields} FROM facebook_posts
      WHERE space=$1 ORDER BY created_at DESC,id DESC LIMIT 20`,[space])).rows.map(postView))??[]
  }

  async post(s:FBScope,id:string):Promise<FBPost|null>{
    if(!validId(id))return null
    return this.run(s,async(db,space)=>{
      const row=(await db.query<PostRow>(`SELECT ${postFields} FROM facebook_posts WHERE space=$1 AND id=$2`,[space,id])).rows[0]
      return row?postView(row):null
    })
  }

  async photo(s:FBScope,id:string):Promise<FBPhoto|null>{
    if(!validId(id))return null
    return this.run(s,async(db,space)=>(await db.query<FBPhoto>(
      "SELECT photo AS bytes,mime FROM facebook_posts WHERE space=$1 AND id=$2 AND photo IS NOT NULL",[space,id])).rows[0]??null)
  }

  async cardPhoto(s:FBScope,image:string):Promise<FBPhoto|null>{
    if(!validImage(image))return null
    return this.run(s,async(db,space)=>(await db.query<FBPhoto>(`SELECT m.photo AS bytes,m.mime
      FROM facebook_card_media m JOIN facebook_posts p ON p.id=m.post
      WHERE p.space=$1 AND m.image=$2 AND p.cards @> jsonb_build_array(jsonb_build_object('image',m.image))`,
      [space,image])).rows[0]??null)
  }

  // A crawler can fetch only the random card URL in a claimed, customer-owned
  // post. No access to draft previews, reviewer assets, or the visual library.
  async publicPhoto(image:string):Promise<FBPhoto|null>{
    if(!validImage(image))return null
    return (await this.pool.query<FBPhoto>(`SELECT m.photo AS bytes,m.mime
      FROM facebook_card_media m JOIN facebook_posts p ON p.id=m.post
      JOIN facebook_spaces s ON s.space=p.space JOIN brands b ON b.id=s.brand_id
      JOIN workspaces w ON w.id=b.workspace_id AND w.owner_user_id=s.owner_id
      JOIN auth_user u ON u.id=s.owner_id AND u."emailVerified"
      WHERE m.image=$1 AND s.expires_at IS NULL AND p.claimed_at IS NOT NULL
      AND p.status IN ('sending','unknown','scheduled','published')
      AND p.page->>'id'=s.page->>'id' AND p.page->>'businessId'=s.page->>'businessId'
      AND p.cards @> jsonb_build_array(jsonb_build_object('image',m.image))
      AND greatest(p.claimed_at,p.scheduled_at)+interval '48 hours'>clock_timestamp()
      AND NOT EXISTS (SELECT 1 FROM brand_profiles bp WHERE bp.brand_id=b.id AND bp.archived)`,
      [image])).rows[0]??null
  }

  async claim(s:FBScope,id:string,pageId:string):Promise<boolean>{
    if(!validId(id)||!numeric(pageId))return false
    return !!await this.run(s,async(db,space,page)=>{
      if(!page||page.id!==pageId)return false
      // run() locks this space before the statement, so concurrent approvals
      // of separately saved copies cannot both pass this guard.
      const claimed=await db.query(`UPDATE facebook_posts p SET status='sending',claimed_at=clock_timestamp()
        WHERE p.space=$1 AND p.id=$2 AND p.status='draft' AND p.page->>'id'=$3 AND p.page->>'businessId'=$4
        AND NOT (p.photo_story AND $5::boolean)
        AND (p.scheduled_at IS NULL OR p.scheduled_at BETWEEN clock_timestamp()+interval '10 minutes'
          AND clock_timestamp()+interval '720 hours')
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p.cards) AS items(card)
          LEFT JOIN facebook_card_media m ON m.post=p.id AND m.image=items.card->>'image'
          WHERE m.image IS NULL)
        AND NOT EXISTS (SELECT 1 FROM facebook_posts prior WHERE prior.space=p.space
          AND prior.content_hash=p.content_hash AND prior.page->>'id'=$3 AND prior.status IN ('sending','unknown','scheduled','published')
          AND (prior.status<>'published' OR prior.published_at>clock_timestamp()-interval '10 minutes'))`,
        [space,id,pageId,page.businessId,s.review])
      return claimed.rowCount===1
    })
  }

  async finish(s:FBScope,id:string,status:"scheduled"|"unknown"|"rejected"|"published",postId:string|null):Promise<void>{
    if(!validId(id)||!["scheduled","published","rejected","unknown"].includes(status)||
       (status==="published"||status==="scheduled"?!validReceipt(postId):postId!==null))throw fail()
    const ok=await this.run(s,async(db,space)=>(await db.query(`UPDATE facebook_posts SET status=$3,post_id=$4,
      published_at=CASE WHEN $3='published' THEN clock_timestamp() END
      WHERE space=$1 AND id=$2 AND status='sending' AND ($4::text IS NULL OR
        (page->>'id'=split_part($4,'_',1) AND ($3='scheduled')=(scheduled_at IS NOT NULL)))`,
      [space,id,status,postId])).rowCount===1)
    if(!ok)throw fail()
  }

  // Only a verified Graph response for this exact receipt can promote a
  // scheduled post. Passing the wall clock deadline alone is not evidence.
  async confirmPublished(s:FBScope,id:string,postId:string):Promise<boolean>{
    if(!validId(id)||!validReceipt(postId))return false
    return !!await this.run(s,async(db,space,page)=>{
      if(!page)return false
      return (await db.query(`UPDATE facebook_posts SET status='published',published_at=clock_timestamp()
        WHERE space=$1 AND id=$2 AND post_id=$3 AND status='scheduled'
        AND page->>'id'=$4 AND page->>'businessId'=$5`,[space,id,postId,page.id,page.businessId])).rowCount===1
    })
  }

  async measured(s:FBScope,id:string,result:FacebookResult):Promise<void>{
    if(!validId(id))throw fail()
    const {permalink,reactions,comments,shares,views,reach}=result
    if(![reactions,comments,shares,views,reach].every(n=>n===null||Number.isSafeInteger(n)&&n>=0))throw fail()
    if(permalink!==null){
      const url=new URL(permalink)
      if(url.protocol!=="https:"||!/(^|\.)facebook\.com$/.test(url.hostname)||url.username||url.password||url.port)throw fail()
    }
    const values={permalink,reactions,comments,shares,views,reach}
    const ok=await this.run(s,async(db,space,page)=>{
      if(!page)return false
      return (await db.query(`UPDATE facebook_posts SET result=$3,measured_at=clock_timestamp()
        WHERE space=$1 AND id=$2 AND status='published' AND page->>'id'=$4 AND page->>'businessId'=$5`,
        [space,id,values,page.id,page.businessId])).rowCount===1
    })
    if(!ok)throw fail()
  }
}

// Caller holds the scoped facebook_spaces lock for the current owner/brand.
export async function readPageGrant(db:PoolClient,space:Buffer,page:FacebookPage|null,
  cipher:ReturnType<typeof createConnectionContextCipher>):Promise<FBConnection|null>{
  if(!page)return null
  const {rows}=await db.query<EncryptedConnectionContext>("SELECT ciphertext,iv,tag FROM facebook_spaces WHERE space=$1",[space])
  if(!rows[0])return null
  try{return {page,token:cipher.open(rows[0],pageAAD(space,page))}}catch{return null}
}
