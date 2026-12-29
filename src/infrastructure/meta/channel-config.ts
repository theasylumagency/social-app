import { createHash } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import { callbackPath, metaPilots, type Pilot } from "./pilot"
import { betaMember } from "../../lib/auth/beta"
import { subscribed } from "../../lib/brand/access"

// A configuration is a permission template. It never selects an account.
// The IG media fetch path is separate and disabled unless explicitly enabled.
// Existing static pins retain their original policy. New beta members choose
// their own linked account separately and use the same app permission template.
export function instagramConfig(pilot:Pilot,env:NodeJS.ProcessEnv=process.env){
  const unda=pilot.graph.appId==="1717116366864383"&&pilot.graph.businessId==="4568349533377368"&&
    pilot.pageId==="1549294398259662"&&(!pilot.instagram||pilot.instagram.username.toLowerCase()==="unda_pro")
  const chooser=pilot.selectable===true&&pilot.graph.appId==="1717116366864383"&&env.UNDA_ACCESS_MODE==="closed-beta"
  return env.META_INSTAGRAM_CONFIG_ID??(unda||chooser?"2994863217553205":"")
}
export const shareInstagram=(env:NodeJS.ProcessEnv=process.env)=>env.META_INSTAGRAM_TRANSFER==="true"&&/^[1-9]\d{0,31}$/.test(env.META_INSTAGRAM_CONFIG_ID??"")
const hash=(text:string)=>createHash("sha256").update(text).digest()

const numeric=(id:unknown):id is string=>typeof id==="string"&&/^[1-9]\d{0,31}$/.test(id)
export const validInstagramName=(s:unknown):s is string=>typeof s==="string"&&/^[a-zA-Z0-9_.]{1,30}$/.test(s)&&!/(^\.|\.\.|\.$)/.test(s)

type GrantRow={
  brandName:string|null
  page:{id:string;businessId:string;name:string}|null
  account:{id:string;username:string;pageId:string}|null
}

/** Scope a direct connection to an authenticated owner's active paid brand.
 * Never borrow primary credentials other than the application's own config.
 * Unbound brands have NO page or portfolio to send to. Subsequent requests
 * pin both to the grant made through the one-shot Page selection. */
export async function memberPilot(db:Pool|PoolClient,ownerId:string,brandId:string):Promise<Pilot|null>{
  if(process.env.UNDA_ACCESS_MODE!=="closed-beta"||!betaMember(ownerId)||
    !/^[a-zA-Z0-9_.:-]{1,256}$/.test(brandId))return null
  const pilots=metaPilots()
  const primary=pilots[0]
  const fixed=pilots.find(p=>p.brandId===brandId)
  if(!primary||(fixed&&fixed.ownerId!==ownerId)||!await subscribed(db,ownerId))return null
  const result=await db.query<GrantRow>(`SELECT f.page,g.account,bp.name AS "brandName" FROM brands b
    LEFT JOIN brand_profiles bp ON bp.brand_id=b.id
    JOIN workspaces w ON w.id=b.workspace_id JOIN auth_user u ON u.id=w.owner_user_id
    LEFT JOIN facebook_spaces f ON f.owner_id=u.id AND f.brand_id=b.id AND f.expires_at IS NULL
    LEFT JOIN ig_trial_connections g ON g.owner_id=u.id AND g.brand_id=b.id AND g.page_id=f.page->>'id'
    WHERE u.id=$1 AND u."emailVerified" AND b.id=$2 AND NOT EXISTS
    (SELECT 1 FROM brand_profiles p WHERE p.brand_id=b.id AND p.archived)`,[ownerId,brandId])
  const row=result.rows[0]
  if(result.rowCount!==1||!row)return null
  const {page,account}=row
  if(page&&(!numeric(page.id)||!numeric(page.businessId)||typeof page.name!=="string"||!page.name.trim()))return null
  const status={...(page?{connectedPage:{id:page.id,name:page.name}}:{}),...(row.brandName?{brandName:row.brandName}:{})}
  if(fixed){
    if(page&&(page.id!==fixed.pageId||page.businessId!==fixed.graph.businessId))return null
    return {...fixed,...status}
  }
  if(page&&pilots.some(p=>p.pageId===page.id))return null
  if(account&&(!page||account.pageId!==page.id||!numeric(account.id)||!validInstagramName(account.username)||
    reservedInstagram(pilots,account.id,account.username)))return null
  const {businessId:_,...graph}=primary.graph
  return {ownerId,brandId,key:primary.key,selectable:true,pageId:page?.id??"",
    graph:page?{...graph,businessId:page.businessId}:graph,...status,
    ...(account?{instagram:{id:account.id,username:account.username,businessVerified:false}}:{})}
}

export function reservedInstagram(pilots:Pilot[],id:string,username:string){
  return username.toLowerCase()==="unda_pro"||pilots.some(p=>p.instagram&&
    (p.instagram.id===id||p.instagram.username.toLowerCase()===username.toLowerCase()))
}

export async function requestPilot(url:URL,pilots:Pilot[],pool:Pool,sessionId:string,ownerId?:string){
  const q=url.searchParams
  if(!pilots[0]||q.getAll("brand").length>1||q.getAll("panel").length>1)return null
  let brandId=q.get("brand")
  if(url.pathname===callbackPath){
    const state=q.get("state")??""
    if(brandId!==null||q.has("panel")||q.getAll("state").length!==1||!/^(ig|fb)_[\w-]{40}$/.test(state))return null
    // Callback URLs are fixed in Meta. Look up the brand by the original
    // session-bound state and then consume it atomically inside its own flow.
    const ig=state.startsWith("ig_")
    const match=await pool.query<{brand_id:string}>(ig?
      `SELECT brand_id FROM ig_trial_attempts WHERE state_hash=$1 AND session_id=$2 AND owner_id=$3
        AND created_at>clock_timestamp()-interval '10 minutes'`:
      `SELECT s.brand_id FROM facebook_authorizations a JOIN facebook_spaces s ON s.space=a.space
        WHERE a.state_hash=$1 AND a.session_hash=$2 AND s.owner_id=$3 AND a.phase='pending'
        AND a.expires_at>clock_timestamp() AND s.expires_at IS NULL`,
      [hash(state),ig?sessionId:hash(sessionId),ownerId??pilots[0].ownerId])
    if(match.rowCount!==1||!match.rows[0])return null
    brandId=match.rows[0].brand_id
  }
  if(ownerId!==undefined){
    if(brandId===null&&pilots[0].ownerId!==ownerId)return null
    return memberPilot(pool,ownerId,brandId??pilots[0].brandId)
  }
  if(brandId===null)return pilots[0]
  return pilots.find(p=>p.brandId===brandId&&p.ownerId===pilots[0]?.ownerId)??null
}
