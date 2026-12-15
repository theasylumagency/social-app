import { createHash } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import { membership, serialized, type Membership } from "../billing/orders"
import type { Profile } from "../billing/workspace"
import { siteHost } from "./website"

export type SiteKind = "site" | "campaign" | "analytics" | "estimate"
type Brand = Pick<Profile,"id"|"name"|"website"|"site_state">
type Cycle = Pick<Membership,"workspace_id"|"cycle_start"|"cycle_end"|"access_plan"|"access_period"|"refund_requested_at">
type Request = {
  id:string
  kind:SiteKind
  note:string
  status:"pending"|"working"|"completed"|"withdrawn"|"closed"
  created_at:Date
}
export type Offer = {kind:SiteKind; key:string}
export type Requests = {entries:Request[]; offers:Offer[]; reserved:boolean}

function fingerprint(brand:Brand,m:Cycle,kind:SiteKind,previous?:Request){
  // The form is scoped to the profile, effective access, and latest decision.
  // Replaying a form after withdrawal cannot silently create a new request.
  return createHash("sha256").update(JSON.stringify([
    m.workspace_id,brand.id,brand.name,brand.website,brand.site_state,
    m.access_plan,m.access_period,m.cycle_start,m.cycle_end,kind,previous?.id,previous?.status
  ])).digest("hex")
}

export async function readSiteRequests(db:Pool|PoolClient,owner:string,brand:Brand,m:Cycle):Promise<Requests>{
  const params=[m.workspace_id,owner,brand.id,m.cycle_start]
  const {rows:entries}=await db.query<Request>(`
    SELECT DISTINCT ON (kind) id,kind,note,status,created_at
    FROM cabinet_site_requests
    WHERE workspace_id=$1 AND owner_id=$2 AND brand_id=$3
      AND (cycle_start=$4 OR status IN ('pending','working'))
    ORDER BY kind,created_at DESC,id DESC`,params)
  const yearly=m.access_plan==="solo"&&m.access_period==="year"
  const reserved=yearly&&!!(await db.query(`
    SELECT 1 FROM cabinet_site_requests
    WHERE workspace_id=$1 AND cycle_start=$2 AND kind IN ('site','campaign')
      AND status IN ('pending','working','completed')`,[m.workspace_id,m.cycle_start])).rowCount
  const offers:Offer[]=[]
  const offer=(kind:SiteKind)=>{
    const last=entries.find(row=>row.kind===kind)
    if(last?.status!=="working"&&last?.status!=="pending")
      offers.push({kind,key:fingerprint(brand,m,kind,last)})
  }
  if(!m.refund_requested_at&&brand.site_state!=="unknown"){
    if(brand.site_state==="existing")offer("analytics")
    if(yearly&&!reserved){
      if(brand.site_state==="none")offer("site")
      if(brand.site_state==="existing")offer("campaign")
    }
    offer("estimate")
  }
  return {entries,offers,reserved}
}

export async function processSiteRequest(pool:Pool,owner:string,form:FormData):Promise<boolean>{
  if(process.env.NODE_ENV==="production"&&process.env.BILLING_MODE!=="flitt-sandbox")return false
  const field=(name:string)=>typeof form.get(name)==="string"?String(form.get(name)).trim():""
  const action=field("action"),key=field("request"),id=field("id"),kind=field("kind"),note=field("note")
  if(!id||!["site.request","site.cancel"].includes(action)||!/^[a-f0-9]{64}$/.test(key))return false
  if(note.length>800||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(note))return false
  const {rows:[workspace]}=await pool.query<{id:string}>("SELECT id FROM workspaces WHERE owner_user_id=$1",[owner])
  if(!workspace)return false
  return serialized(pool,workspace.id,async db=>{
    const m=await membership(db,workspace.id)
    if(!m||m.cycle_start.getTime()>Date.now())return false
    const {rows:[brand]}=await db.query<Brand>(`
      SELECT b.id,p.name,p.website,CASE WHEN p.website<>'' THEN 'existing' ELSE p.site_state END AS site_state
      FROM workspaces w
      JOIN brands b ON b.workspace_id=w.id JOIN brand_profiles p ON p.brand_id=b.id
      WHERE w.id=$1 AND w.owner_user_id=$2 AND b.id=$3 AND NOT p.archived
      FOR UPDATE OF b,p`,[workspace.id,owner,id])
    if(!brand)return false
    if(action==="site.cancel"){
      const canceled=await db.query(`
        UPDATE cabinet_site_requests SET status='withdrawn',updated_at=clock_timestamp()
        WHERE workspace_id=$1 AND owner_id=$2 AND brand_id=$3 AND id=$4 AND status='pending'`,
        [workspace.id,owner,id,key])
      return canceled.rowCount===1
    }
    if(m.refund_requested_at)return false
    const {entries,offers}=await readSiteRequests(db,owner,brand,m)
    const existing=entries.find(r=>r.id===key)
    if(existing)return existing.status==="pending"&&existing.kind===kind&&existing.note===note
    if(!offers.some(o=>o.kind===kind&&o.key===key))return false
    const created=await db.query(`
      INSERT INTO cabinet_site_requests
        (id,workspace_id,owner_id,brand_id,brand_name,site_state,site_host,plan,period,cycle_start,kind,note)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT DO NOTHING`,
      [key,workspace.id,owner,id,brand.name,brand.site_state,siteHost(brand.website),m.access_plan,m.access_period,m.cycle_start,kind,note])
    return created.rowCount===1
  })
}
