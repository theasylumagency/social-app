import {createHash,createHmac,createCipheriv,createDecipheriv,hkdfSync,randomBytes,randomUUID} from "node:crypto"
import type {Pool} from "pg"
import {authOrigin} from "../auth/environment"
import {brandWebsite,siteHost} from "./website"
import {exchange,GAError,googleUrl,listStreams,readLinkedStream,refresh,report,type Client,type Stream,type Stats} from "./ga-client"
import {detectGATags} from "./ga-tags"
import {matchGAStreams,type Candidate} from "./ga-matches"
import {utcDate,validPeriod,shift} from "../../application/analytics/brand-overview"

type Config={client:Client;secret:string;detect?:typeof detectGATags}
export type Viewer={owner:string;session:string}
type Link=Stream&{link:string;token_box:string}
type Intent={brand_id:string;owner_id:string;host:string;state_hash:string;version:string;cursor_key:string;choices:Candidate[]}
export type Access={link:Pick<Link,"name"|"host"|"link"|"property"|"stream">|null;
  pending:{version:string;choices:Candidate[];more:boolean}|null}
const hash=(s:string)=>createHash("sha256").update(s).digest("hex")
const key=(s:string)=>createHmac("sha256",s)
const base=(x:Buffer)=>x.toString("base64url")
const random=()=>base(randomBytes(32))
const fail=():never=>{throw new GAError("access")}
const label=(a:Viewer,brand:string)=>JSON.stringify([a.owner,brand])
const binding=(a:Viewer)=>a.session&&a.owner?hash(JSON.stringify([a.owner,a.session])):fail()
const verifier=(c:Config,state:string)=>key(c.secret).update("unda/ga/verifier/"+state).digest("base64url")
const boxKey=(c:Config)=>Buffer.from(hkdfSync("sha256",c.secret,c.client.clientId,"unda/ga4/v1",32))
function seal(c:Config,aad:string,raw:string){
  const nonce=randomBytes(12),cipher=createCipheriv("aes-256-gcm",boxKey(c),nonce)
  cipher.setAAD(Buffer.from(aad))
  const payload=Buffer.concat([cipher.update(raw,"utf8"),cipher.final()])
  return [nonce,cipher.getAuthTag(),payload].map(base).join(".")
}
function unseal(c:Config,aad:string,box:string){
  try{
    const [nonce,tag,payload]=box.split(".").map(x=>Buffer.from(x,"base64url"))
    const decipher=createDecipheriv("aes-256-gcm",boxKey(c),nonce!)
    decipher.setAAD(Buffer.from(aad))
    decipher.setAuthTag(tag!)
    return Buffer.concat([decipher.update(payload!),decipher.final()]).toString("utf8")||fail()
  }catch{return fail()}
}
function pendingKey(a:Viewer,i:Pick<Intent,"brand_id"|"state_hash"|"host">){
  return JSON.stringify(["pending",binding(a),i.brand_id,i.host,i.state_hash])
}
function linkKey(owner:string,brand:string,l:Stream&{link:string}){
  return JSON.stringify(["confirmed",owner,brand,l.link,l.host,l.property,l.stream])
}
export function googleSettings():Config{
  const {GOOGLE_CLIENT_ID:clientId,GOOGLE_CLIENT_SECRET:clientSecret,BETTER_AUTH_SECRET:secret}=process.env
  if(!clientId||!clientSecret||!secret||secret.length<32)throw new GAError("setup")
  return {client:{clientId,clientSecret,redirectUri:authOrigin()+"/cabinet/brand"},secret}
}
const active=` FROM brands b JOIN workspaces w ON w.id=b.workspace_id
  JOIN brand_profiles p ON p.brand_id=b.id JOIN sandbox_checkouts c ON c.workspace_id=w.id
  WHERE w.owner_user_id=$1 AND b.id=$2 AND NOT p.archived AND p.website<>'' AND c.state='approved'
  AND c.access_plan IN ('solo','studio','agency') AND c.access_period IN ('month','year')
  AND c.demo_expired_at IS NULL AND c.demo_refund_at IS NULL AND c.cycle_start<=now() AND c.cycle_end>now()`
async function websiteFor(pool:Pool,owner:string,brand:string){
  const row=(await pool.query<{website:string}>("SELECT p.website"+active,[owner,brand])).rows[0]
  const host=row&&siteHost(row.website)
  if(!host)return fail()
  return {host,origin:new URL(brandWebsite(row.website)!).origin}
}
async function hostFor(pool:Pool,owner:string,brand:string){
  return (await websiteFor(pool,owner,brand)).host
}
async function tagsFor(origin:string,c:Config){
  try{return await (c.detect??detectGATags)(origin)}
  catch{return []}
}
export async function gaView(pool:Pool,a:Viewer,brand:string,website:string,hasCookie:boolean):Promise<Access>{
  const host=siteHost(website)
  if(!host)return {link:null,pending:null}
  const args=[a.owner,brand,host]
  const link=(await pool.query<NonNullable<Access["link"]>>(`SELECT link,host,property,stream,name
    FROM ga_connections WHERE owner_id=$1 AND brand_id=$2 AND host=$3`,args)).rows[0]??null
  const pending=hasCookie?(await pool.query<NonNullable<Access["pending"]>>(`SELECT version,choices,cursor_key<>'' AS more
    FROM ga_intents WHERE owner_id=$1 AND brand_id=$2 AND host=$3 AND session_hash=$4
      AND expires_at>now() AND phase='choice'`,[...args,binding(a)])).rows[0]??null:null
  return {link,pending}
}
export async function beginGA(pool:Pool,a:Viewer,brand:string,expected:string,c=googleSettings()){
  const host=await hostFor(pool,a.owner,brand)
  if(host!==expected)return fail()
  const state=random(),url=googleUrl(c.client,state,verifier(c,state))
  await pool.query("DELETE FROM ga_intents WHERE expires_at<=now()")
  await pool.query(`INSERT INTO ga_intents(owner_id,brand_id,host,state_hash,session_hash,phase,version)
    VALUES($1,$2,$3,$4,$5,'start',$6)
    ON CONFLICT(brand_id) DO UPDATE SET owner_id=excluded.owner_id,host=excluded.host,state_hash=excluded.state_hash,
      session_hash=excluded.session_hash,phase='start',version=excluded.version,choices='[]',cursor_key='',expires_at=excluded.expires_at`,
    [a.owner,brand,host,hash(state),binding(a),randomUUID()])
  return url
}
async function page(pool:Pool,a:Viewer,i:Intent,access:string,c:Config){
  const {host,origin}=await websiteFor(pool,a.owner,i.brand_id)
  if(host!==i.host)return fail()
  const [items,tags]=await Promise.all([listStreams(access,host,i.cursor_key),tagsFor(origin,c)])
  const choices=matchGAStreams(host,i.choices,items.items,tags)
  if(choices.length>10000)throw new GAError("temporary")
  const saved=await pool.query(`UPDATE ga_intents SET version=$1,phase='choice',choices=$2,cursor_key=$3
    WHERE version=$4 AND session_hash=$5 AND expires_at>now()`,[randomUUID(),JSON.stringify(choices),items.next,i.version,binding(a)])
  if(!saved.rowCount)return fail()
}
export async function finishGA(pool:Pool,a:Viewer,state:string,code:string,c=googleSettings()){
  if(!/^[A-Za-z0-9_-]{43}$/.test(state))return fail()
  // A code is consumed once by the initiating UNDA session, including on denial.
  const i=(await pool.query<Intent>(`UPDATE ga_intents SET phase='exchange'
    WHERE owner_id=$1 AND state_hash=$2 AND session_hash=$3 AND expires_at>now() AND phase='start' RETURNING *`,
    [a.owner,hash(state),binding(a)])).rows[0]
  if(!i)return fail()
  if(!code){
    await pool.query("DELETE FROM ga_intents WHERE version=$1",[i.version])
    return {brand:i.brand_id,box:""}
  }
  if(code.length>4096||await hostFor(pool,a.owner,i.brand_id)!==i.host)return fail()
  const tokens=await exchange(c.client,code,verifier(c,state))
  // Until explicit confirmation the sealed refresh token lives only in a
  // short-lived HttpOnly cookie. The database contains no unconfirmed secret.
  const box=seal(c,pendingKey(a,i),tokens.refresh)
  if(box.length>3600)throw new GAError("setup")
  await page(pool,a,i,tokens.access,c)
  return {brand:i.brand_id,box}
}
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
export async function chooseGA(pool:Pool,a:Viewer,brand:string,version:string,box:string,choice:string,c=googleSettings()){
  if(!uuid.test(version))return fail()
  const args=[a.owner,brand,version,binding(a)]
  const where=` WHERE owner_id=$1 AND brand_id=$2 AND version=$3 AND session_hash=$4 AND expires_at>now() AND phase='choice'`
  if(choice==="cancel"){
    if(!(await pool.query("DELETE FROM ga_intents"+where,args)).rowCount)return fail()
    return
  }
  const i=(await pool.query<Intent>("SELECT * FROM ga_intents"+where,args)).rows[0]
  if(!i||i.host!==await hostFor(pool,a.owner,brand))return fail()
  const token=unseal(c,pendingKey(a,i),box)
  if(choice==="more"){
    if(!i.cursor_key)return fail()
    return page(pool,a,i,await refresh(c.client,token),c)
  }
  const stream=/^\d{1,4}$/.test(choice)?i.choices[Number(choice)]:null
  if(!stream||stream.host!==i.host)return fail()
  const link={...stream,link:randomUUID()}
  const value=seal(c,linkKey(a.owner,brand,link),token)
  const db=await pool.connect()
  try{
    await db.query("BEGIN")
    const row=(await db.query("SELECT p.website"+active+" FOR UPDATE OF b,p,c",[a.owner,brand])).rows[0]
    if(!row||siteHost(row.website)!==i.host||!(await db.query("DELETE FROM ga_intents"+where,args)).rowCount)fail()
    await db.query(`INSERT INTO ga_connections(owner_id,brand_id,host,link,property,stream,name,token_box)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(brand_id) DO UPDATE SET
      owner_id=excluded.owner_id,host=excluded.host,link=excluded.link,property=excluded.property,
      stream=excluded.stream,name=excluded.name,token_box=excluded.token_box,connected_at=now()`,
      [a.owner,brand,link.host,link.link,link.property,link.stream,link.name,value])
    await db.query("COMMIT")
    cache.delete(label(a,brand))
  }catch(e){await db.query("ROLLBACK");throw e}finally{db.release()}
}
export async function verifyGATag(pool:Pool,a:Viewer,brand:string,link:string,c=googleSettings()){
  if(!uuid.test(link))return fail()
  const {host,origin}=await websiteFor(pool,a.owner,brand)
  const args=[a.owner,brand,link,host]
  const where=" FROM ga_connections WHERE owner_id=$1 AND brand_id=$2 AND link=$3 AND host=$4"
  const saved=(await pool.query<Link>("SELECT *"+where,args)).rows[0]
  if(!saved)return fail()
  const token=unseal(c,linkKey(a.owner,brand,saved),saved.token_box)
  const [stream,tags]=await Promise.all([
    refresh(c.client,token).then(access=>readLinkedStream(access,saved)),tagsFor(origin,c)
  ])
  if(!(await pool.query("SELECT 1"+where,args)).rowCount||await hostFor(pool,a.owner,brand)!==host)return fail()
  const result=matchGAStreams(host,[],[stream],tags)[0]!
  return {tagMatch:result.tagMatch,measurementId:result.measurementId??null}
}
export async function disconnectGA(pool:Pool,a:Viewer,brand:string,link:string){
  if(!uuid.test(link))return fail()
  const r=await pool.query(`WITH removed AS (DELETE FROM ga_connections g USING brands b,workspaces w
      WHERE g.owner_id=$1 AND g.brand_id=$2 AND g.link=$3 AND b.id=g.brand_id AND w.id=b.workspace_id AND w.owner_user_id=g.owner_id
      RETURNING g.brand_id), cleared AS (DELETE FROM ga_intents WHERE brand_id IN (SELECT brand_id FROM removed))
      SELECT brand_id FROM removed`,[a.owner,brand,link])
  if(!r.rowCount)return fail()
  cache.delete(label(a,brand))
}
type Snapshot={key:string;expires:number;value:Promise<Stats>}
const cache=new Map<string,Snapshot>()
export async function gaReport(pool:Pool,a:Viewer,brand:string,from:string,to:string,c=googleSettings()){
  if(!validPeriod(from,to,shift(utcDate(Date.now()),-1)))return fail()
  const host=await hostFor(pool,a.owner,brand)
  const get=async()=>(await pool.query<Link>("SELECT * FROM ga_connections WHERE brand_id=$1 AND owner_id=$2 AND host=$3",[brand,a.owner,host])).rows[0]
  const saved=await get()
  if(!saved)return fail()
  const key=[saved.link,from,to].join(":"),id=label(a,brand),before=cache.get(id)
  if(before?.key===key&&before.expires>Date.now())return before.value
  const load=async()=>{
    const token=unseal(c,linkKey(a.owner,brand,saved),saved.token_box)
    const stats=await report(await refresh(c.client,token),saved,from,to)
    if((await get())?.link!==saved.link||await hostFor(pool,a.owner,brand)!==host)return fail()
    return stats
  }
  if(cache.size>=500)cache.delete(cache.keys().next().value!)
  const entry={key,expires:Date.now()+900000,value:load()}
  cache.set(id,entry)
  const timer=setTimeout(()=>{if(cache.get(id)===entry)cache.delete(id)},900000)
  timer.unref()
  try{return await entry.value}catch(e){if(cache.get(id)===entry)cache.delete(id);throw e}
}
