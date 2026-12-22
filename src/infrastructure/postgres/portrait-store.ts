import { SOCIAL_CHANNEL_NAMES } from "../../core/domain/operating-policy"
import type { Pool,PoolClient } from "pg"
import { domain, inspect, type Snapshot } from "../../lib/preview/website"
import type { DocumentRow } from "../../lib/preview/store"
import { validAnswer,voices,type Evidence,type AnswerKey } from "../../lib/brand/portrait"

const scope=`FROM brands b JOIN workspaces w ON w.id=b.workspace_id
  JOIN brand_profiles p ON p.brand_id=b.id
  WHERE w.owner_user_id=$1 AND b.id=$2 AND NOT p.archived
    AND EXISTS(SELECT 1 FROM sandbox_checkouts c WHERE c.workspace_id=w.id AND c.state='approved'
      AND c.demo_expired_at IS NULL AND c.demo_refund_at IS NULL AND c.cycle_end>now())`
type EventRow={kind:"profile"|"site"|AnswerKey;value:string;created_at:Date;id:string}
type SiteRow={host:string;snapshot:Snapshot|null;observed_at:Date|null;state:"checking"|"ready"|"unavailable"|"insufficient";due:boolean}
const due="attempted_at < now()-CASE state WHEN 'checking' THEN interval '10 minutes' WHEN 'ready' THEN interval '7 days' ELSE interval '1 day' END"
function hostFor(website:string){
  try{return domain(website)}catch{return ""}
}
const stamp=(time:Date)=>time.toLocaleDateString("ka-GE",{timeZone:"Asia/Tbilisi",day:"numeric",month:"short",year:"numeric"})
async function latest(db:PoolClient|Pool,id:string){
  const result:Evidence["answers"]={voice:null,topic:null}
  const {rows}=await db.query<EventRow>(`SELECT DISTINCT ON(kind) kind,value,id FROM brand_portrait_events
    WHERE brand_id=$1 AND kind IN ('voice','topic') ORDER BY kind,id DESC`,[id])
  for(const {kind,value,id:version} of rows)if(kind==="voice"||kind==="topic")result[kind]={value,version:String(version)}
  return result
}
export async function answerPortrait(pool:Pool,owner:string,form:FormData){
  const read=(key:string)=>String(form.get(key)??"").trim()
  const id=read("id"),key=read("key"),value=read("value")
  if(!id||id.length>200||!validAnswer(key,value))return false
  const db=await pool.connect()
  try{
    await db.query("BEGIN")
    const {rowCount}=await db.query("SELECT b.id "+scope+" FOR UPDATE OF b",[owner,id])
    if(!rowCount){await db.query("ROLLBACK");return false}
    const before=(await latest(db,id))[key as AnswerKey]
    if((before?.version??"")!==read("version")){await db.query("ROLLBACK");return false}
    if(before?.value!==value)await db.query("INSERT INTO brand_portrait_events(brand_id,kind,value) VALUES($1,$2,$3)",[id,key,value])
    await db.query("COMMIT")
    return true
  }catch(e){await db.query("ROLLBACK");throw e}finally{db.release()}
}

// The scheduler has no URL parameter. Pick only the stored homepage of a current paid brand.
// A reservation survives a restart. Do not keep database locks while waiting for the public site.
export async function observeSite(pool:Pool,owner:string,id:string,reader=inspect){
  const lock=await pool.query<{host:string}>(`WITH eligible AS (
    SELECT b.id,p.website ${scope} AND p.website<>'' FOR UPDATE OF b
  ) INSERT INTO brand_portrait_sites(brand_id,host,state)
    SELECT id,website,'checking' FROM eligible
    ON CONFLICT(brand_id) DO UPDATE SET state='checking',attempted_at=now(),host=excluded.host,
      snapshot=CASE WHEN brand_portrait_sites.host=excluded.host THEN brand_portrait_sites.snapshot END,
      observed_at=CASE WHEN brand_portrait_sites.host=excluded.host THEN brand_portrait_sites.observed_at END
    WHERE ${due.replaceAll("attempted_at","brand_portrait_sites.attempted_at").replace("CASE state","CASE brand_portrait_sites.state")}
    RETURNING host`,[owner,id])
  const saved=lock.rows[0]?.host
  if(!saved)return
  const host=hostFor(saved)
  let site:Snapshot|null=null,state="unavailable"
  try{
    if(host){
      const data=await reader(saved)
      if(domain(data.url)===host){site=data;state="ready"}
    }
  }catch(err){if(err instanceof Error&&err.message==="insufficient")state="insufficient"}
  await pool.query(`WITH active AS (SELECT b.id ${scope} AND p.website=$3),
    current_site AS (SELECT s.brand_id,s.snapshot FROM brand_portrait_sites s JOIN active a ON a.id=s.brand_id
      WHERE s.host=$3 AND state='checking' FOR UPDATE OF s),
    updated AS (UPDATE brand_portrait_sites s SET state=$4,snapshot=coalesce($5::jsonb,s.snapshot),
      observed_at=CASE WHEN $5::jsonb IS NULL THEN s.observed_at ELSE now() END FROM current_site old
      WHERE s.brand_id=old.brand_id RETURNING s.brand_id,old.snapshot AS previous)
    INSERT INTO brand_portrait_events(brand_id,kind,value)
      SELECT brand_id,'site',CASE WHEN previous IS NULL THEN 'შევისწავლეთ ვებსაიტის მთავარი გვერდი.' ELSE 'ვებსაიტის მთავარ გვერდზე ინფორმაცია განახლდა.' END
      FROM updated WHERE $5::jsonb IS NOT NULL AND previous IS DISTINCT FROM $5::jsonb`,[owner,id,saved,state,site])
}

export async function portrait(pool:Pool,owner:string,id:string,docs:DocumentRow[]){
  const brand=(await pool.query<{website:string;updated_at:Date}>("SELECT p.website,p.updated_at "+scope,[owner,id])).rows[0]
  if(!brand)return null
  const [check,answers,events,social]=await Promise.all([
    pool.query<SiteRow>("SELECT *,"+due+" AS due FROM brand_portrait_sites WHERE brand_id=$1",[id]),
    latest(pool,id),
    pool.query<EventRow>("SELECT * FROM brand_portrait_events WHERE brand_id=$1 ORDER BY id DESC LIMIT 30",[id]),
    pool.query<{channel:keyof typeof SOCIAL_CHANNEL_NAMES;name:string;connected_at:Date|null}>(`SELECT a.channel,coalesce(nullif(a.display_name,''),a.username,a.channel) AS name,c.connected_at
      FROM social_publishing_accounts a JOIN social_provider_account_bindings c ON a.id=c.publishing_account_id AND a.brand_id=c.brand_id
      WHERE a.brand_id=$1 AND c.binding_status='active' AND c.connection_status='connected' ORDER BY a.channel,a.id`,[id])
  ])
  const host=hostFor(brand.website),row=check.rows[0],valid=row?.host===brand.website?row:null
  const saved=host?docs.find(d=>d.domain===host&&hostFor(d.snapshot.url)===host):undefined
  const useSaved=!!saved&&(!valid?.observed_at||valid.observed_at<saved.created_at)
  const site=useSaved?saved.snapshot:valid?.snapshot??null
  const time=useSaved?saved.created_at:valid?.observed_at
  const history=events.rows.map(e=>({at:e.created_at,text:e.kind==="topic"?"პოსტის თემად აირჩიე „"+e.value+"“.":e.kind==="voice"?
    "მიმართვის ფორმად აირჩიე „"+voices[e.value as keyof typeof voices]+"“.":e.value}))
  if(!events.rows.some(e=>e.kind==="profile"))history.push({at:brand.updated_at,text:"ბრენდის პროფილი შენახულია."})
  const accounts=social.rows.map(a=>{
    const channel=SOCIAL_CHANNEL_NAMES[a.channel]
    if(a.connected_at)history.push({at:a.connected_at,text:"დაუკავშირდა "+channel+" · "+a.name})
    return {name:a.name,channel}
  })
  if(saved)history.push({at:saved.created_at,text:"შენახული კვლევა · "+host})
  const evidence:Evidence={host,site,observed:time?stamp(time):"",saved:useSaved,accounts,answers,
    status:!brand.website?"absent":!host?"unavailable":valid?.state??(row&&!row.due?"deferred":"waiting"),
    history:history.sort((a,b)=>b.at.getTime()-a.at.getTime()).slice(0,30).map(h=>({date:stamp(h.at),text:h.text}))}
  return {evidence,due:!!host&&(!row||row.due)}
}
