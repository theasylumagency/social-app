import {parseDiscussion,type Discuss} from "../../lib/brand/discussion"
import {converse,discussion} from "./cabinet-discussion-store"
import {createHash} from "node:crypto"
import type {Pool,PoolClient} from "pg"
import {shift, type Report} from "../../application/analytics/brand-overview"
import {
  assess,lastSunday,priorities,propose,weekly,
  type StrategyScreen,type Entry,type Plan,type Priority,type Frame,type PriorRecord
} from "../../lib/brand/strategy"
import {portrait} from "./portrait-store"
import {overviewAccounts,type AccountScope} from "./overview-store"
import {brandReport} from "../zernio/brand-overview"
import {createZernioClient} from "../zernio/client"
import {readZernioEnvironment} from "../zernio/environment"

const fingerprint=(o:unknown)=>createHash("sha256").update(JSON.stringify(o)).digest("hex")
const scope=`SELECT b.id,coalesce(bp.name,'ბრენდი') AS name,bp.updated_at
  FROM brands b JOIN workspaces w ON w.id=b.workspace_id
  LEFT JOIN brand_profiles bp ON bp.brand_id=b.id
  JOIN billing_access c ON c.workspace_id=w.id AND c.state='approved'
    AND c.demo_expired_at IS NULL AND c.demo_refund_at IS NULL AND c.cycle_end>now()
  WHERE w.owner_user_id=$1 AND b.id=$2 AND NOT coalesce(bp.archived,false)`
type DbEntry=Entry&{account_set:string}
const fields="id::text,kind,recorded_at AS date,account_set,reason,plan,frame,assessment"
const clean=(r:DbEntry):Entry=>({id:r.id,date:r.date,kind:r.kind,reason:r.reason,plan:r.plan,frame:r.frame,assessment:r.assessment})
export type StrategyCommand=Discuss|{action:"inspect"}
  |{action:"read"}
  |{action:"approve";version:string}
  |{action:"keep";version:string;reason:string}
  |{action:"revise";version:string;reason:string;priority:Priority;format:Plan["format"]}

export function parseStrategy(form:FormData):StrategyCommand|null {
  const get=(k:string)=>String(form.get(k)??"").trim()
  const action=get("action").slice("strategy.".length),version=get("version")
  if(action==="discuss")return parseDiscussion(form,false)
  if(action==="read")return {action}
  if(!/^[0-9a-f]{64}$/.test(version))return null
  if(action==="approve")return {action,version}
  const reason=get("reason")
  if(reason.length<3||reason.length>1200||/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u.test(reason))return null
  if(action==="keep")return {action,version,reason}
  const priority=get("priority"),format=get("format")
  if(action!=="revise"||!Object.hasOwn(priorities,priority)||(format!=="series"&&format!=="single"))return null
  return {action,version,reason,priority:priority as Priority,format}
}

type Reader=(owner:string,brand:string,accounts:AccountScope[],start:string,end:string)=>Promise<Report>
const read:Reader=async(owner,brand,accounts,start,end)=>{
  const apiKey=process.env.ZERNIO_ANALYTICS_KEY?.trim()
  if(!apiKey)return {status:"pending"}
  const client=createZernioClient({...readZernioEnvironment(),apiKey},{timeoutMs:6500})
  return brandReport(client,owner,brand,accounts,start,end)
}
async function history(db:PoolClient,owner:string,brand:string){
  // Preserve the old notebook, recorded proposals, approved objectives and actual observations.
  // Do not reconstruct an approval from a note or the current reading of a past metric.
  return (await db.query<PriorRecord>(`
    SELECT updated_at AS date,'შენახული ჩანაწერი' AS label,body FROM brand_work_notes WHERE brand_id=$2 AND section='strategy'
    UNION ALL SELECT created_at,CASE WHEN payload->>'approvedAt' IS NOT NULL THEN 'ადრინდელი სტრატეგია' ELSE 'ადრინდელი წინადადება' END,
       concat_ws(E'\\n',payload#>>'{proposal,objective}',payload#>>'{proposal,rationale}',nullif(payload->>'comment',''))
      FROM social_strategies WHERE brand_id=$2 AND owner_user_id=$1 AND payload#>>'{proposal,objective}' IS NOT NULL
    UNION ALL SELECT reviewed_at,'კვირის დაკვირვება · '||week_start::text,
      concat_ws(E'\\n',nullif(payload->>'businessContext',''),
        (SELECT string_agg(o->>'observation',E'\\n') FROM jsonb_array_elements(payload->'observations') o),
        (SELECT string_agg(x,E'\\n') FROM jsonb_array_elements_text(payload->'execution') x))
      FROM social_week_reviews WHERE brand_id=$2 ORDER BY date DESC`,[owner,brand])).rows.filter(t=>t.body)
}
async function log(db:PoolClient,owner:string,brand:string){
  const {rows}=await db.query<DbEntry>(`SELECT ${fields} FROM cabinet_strategy_events
    WHERE brand_id=$2 AND actor_id=$1 ORDER BY cabinet_strategy_events.id DESC`,[owner,brand])
  // pg parses timestamps as Date. Normalize before hashing or comparing dates.
  return rows.map(row=>({...row,date:new Date(row.date).toISOString()}))
}
export class StrategyConflict extends Error {}

export async function cabinetStrategy(pool:Pool,owner:string,brand:string,cmd:StrategyCommand,reader:Reader=read,now=new Date()):Promise<StrategyScreen|null>{
  if(!brand||brand.length>200)return null
  const params=[owner,brand]
  const profile=(await pool.query(scope,params)).rows[0]
  if(!profile)return null
  const [report,accounts]=await Promise.all([portrait(pool,owner,brand,[]),overviewAccounts(pool,owner,brand)])
  if(!report)return null
  const end=lastSunday(now),accountSet=fingerprint(accounts.map(a=>[a.channel,a.account,a.profile]))
  const channels=[...new Set(accounts.map(a=>a.channel))]
  const parts=await Promise.all(accounts.map(a=>a.allowed?
    reader(owner,brand,[a],shift(end,-55),end).catch(():Report=>({status:"unavailable"})):
    Promise.resolve<Report>({status:"access"})))
  const missing=parts.find(p=>p.status!=="ready")
  const aggregate:Report=missing??{status:"ready",series:parts.flatMap(p=>p.status==="ready"?p.series:[])}
  const frame:Frame={weeks:weekly(aggregate,end),channels,status:accounts.length?aggregate.status:"disconnected",
    byChannel:channels.map(channel=>{
      const matches=parts.filter((_,i)=>accounts[i]?.channel===channel)
      const absent=matches.find(p=>p.status!=="ready")
      return {channel,weeks:weekly(absent??{status:"ready",series:matches.flatMap(p=>p.status==="ready"?p.series:[])},end)}
    })}
  // Never hold a database lock during the provider request. Recheck entitlements and bindings.
  const db=await pool.connect()
  try{
    await db.query("BEGIN")
    // Weekly editing and private media lock workspace before brand. A
    // concurrent strategy read must not hold the brand while waiting on it.
    await db.query("SELECT id FROM workspaces WHERE owner_user_id=$1 AND id=(SELECT workspace_id FROM brands WHERE id=$2) FOR UPDATE",params)
    const live=(await db.query(scope+" FOR UPDATE OF b,w",params)).rows[0]
    if(!live){await db.query("ROLLBACK");return null}
    if(fingerprint(live)!==fingerprint(profile)||fingerprint(await overviewAccounts(db,owner,brand))!==fingerprint(accounts))throw new StrategyConflict()
    const previous=await history(db,owner,brand)
    let rows=await log(db,owner,brand)
    const append=async(kind:Entry["kind"],plan:Plan,reason:string,assessment:Entry["assessment"]=null)=>{
      await db.query(`INSERT INTO cabinet_strategy_events
        (actor_id,brand_id,kind,period_end,account_set,plan,frame,reason,assessment)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[owner,brand,kind,end,accountSet,plan,frame,reason,assessment])
      rows=await log(db,owner,brand)
    }
    const e=report.evidence
    const approved=rows.find(r=>r.kind==="approved")
    const incompatible=approved&&approved.account_set!==accountSet
    if(cmd.action==="read"&&approved&&!incompatible&&!rows.some(r=>r.kind==="review"&&r.frame.weeks.at(-1)?.date===end)){
      const previousReview=rows.find(r=>r.kind==="review"&&BigInt(r.id)>BigInt(approved.id))
      const review=assess(approved.plan,frame,approved.date.slice(0,10),previousReview?.assessment?.threshold)
      if(review)await append("review",approved.plan,review.why,review)
    }
    function view():StrategyScreen{
      const active=rows.find(r=>r.kind==="approved")
      const decision=rows.find(r=>r.kind!=="review")
      const proposal=decision?.kind==="proposal"?decision:null
      const changed=active&&active.account_set!==accountSet
      const latest=rows[0]
      const triggered=latest?.kind==="review"&&latest.assessment?.state==="change"&&latest.frame.weeks.at(-1)?.date===end
      let draft:Plan|null=null
      if(proposal?.account_set==="initial-study"&&live.updated_at&&live.updated_at.toISOString()<=proposal.date){
        // Carry over the original recommendation, still pending approval.
        // Once an account is linked, only present real channels as connected.
        draft={...proposal.plan}
        if(channels.length)draft.roles=propose(live.name,e,frame,draft.priority,draft.brief,draft.format).roles
      }
      else if(proposal)draft=propose(live.name,e,frame,proposal.plan.priority,proposal.plan.brief,proposal.plan.format)
      else if(!active)draft=propose(live.name,e,frame)
      else if((changed&&accounts.length>0)||triggered)draft=propose(live.name,e,frame,active.plan.priority,active.plan.brief,
        changed?active.plan.format:active.plan.format==="series"?"single":"series")
      // A weaker period must never silently lower the previously agreed bar.
      if(active&&draft&&!changed&&draft.signal===active.plan.signal){
        const recent=rows.find(r=>r.kind==="review"&&BigInt(r.id)>BigInt(active.id))
        draft.threshold=active.plan.threshold??recent?.assessment?.threshold??draft.threshold
      }
      const warning=changed&&accounts.length===0?"ანგარიშები აღარ არის დაკავშირებული. ძველი ჩანაწერები შენარჩუნებულია.":changed?"დაკავშირებული ანგარიშები შეიცვალა. სხვადასხვა ანგარიშის შედეგებს ძველი ზღვრით ვერ შევაფასებთ. გადაამოწმე არხები და შეფასების ახალი პირობა.":
        proposal?proposal.reason:triggered?latest.assessment!.next:""
      const version=fingerprint([owner,brand,live,latest?.id,accountSet,draft,frame,warning])
      return {current:active?clean(active):null,draft,frame,previous,warning,version,archive:rows.map(clean)}
    }
    const before=view()
    if(cmd.action==="discuss"){
      const plan=before.draft??before.current!.plan
      const result=await converse(db,[owner,brand,"strategy"],before.version,cmd,{
        kind:"strategy",plan,frame,review:before.archive.find(r=>r.kind==="review")?.assessment?.why??""
      })
      if(result?.change.kind==="strategy"){
        const {priority,format}=result.change
        const brief=[plan.brief,result.reason].filter(Boolean).join("\n").slice(-1200)
        await append("proposal",propose(live.name,e,frame,priority,brief,format),result.reason)
      }
    }else if(cmd.action!=="read"&&cmd.action!=="inspect"){
      if(cmd.version!==before.version)throw new StrategyConflict()
      if(cmd.action==="approve"&&before.draft){
        const why=before.warning||before.draft.rationale
        await append("approved",before.draft,why)
      }else if(cmd.action==="revise"){
        const plan=propose(live.name,e,frame,cmd.priority,cmd.reason,cmd.format)
        await append("proposal",plan,cmd.reason)
      }else if(cmd.action==="keep"&&before.current&&before.draft){
        await append("kept",before.current.plan,cmd.reason)
      }else throw new StrategyConflict()
    }
    const result=view()
    if(cmd.action!=="inspect")result.discussion=await discussion(db,[owner,brand,"strategy"])
    await db.query("COMMIT")
    return result
  }catch(error){await db.query("ROLLBACK");throw error}finally{db.release()}
}
