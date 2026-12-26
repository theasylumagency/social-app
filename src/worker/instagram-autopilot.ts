import { createHash, randomBytes, randomUUID } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import sharp from "sharp"
import { metaOrigin, trialPath, type Pilot } from "../infrastructure/meta/pilot"
import type { InstagramAccount, instagramProvider } from "../infrastructure/meta/instagram"
import type { EncryptedConnectionContext } from "../application/social-connections/connection-flow"
import { createConnectionContextCipher } from "../infrastructure/zernio/connection-context"
import { weeklyCandidates, type Candidate } from "../infrastructure/postgres/autopilot-source"
import { delegation, ids, pilotMatches, transaction } from "../infrastructure/postgres/autopilot-store"
import type { Job, ChannelStore } from "../infrastructure/postgres/channel-store"
import { instagramAction } from "../infrastructure/web/channel-actions"
import type { SendAuthEmail } from "../lib/auth/email"

type Input = {
  pool:Pool; pilot:Pilot; instagram:ReturnType<typeof instagramProvider>
  sendEmail:SendAuthEmail
  candidates?: typeof weeklyCandidates
}
type Pending = {id:string;source_run:string;source_key:string;version:string;job_id:string;due_at:Date;
  state:"review"|"queued"|"held";awaiting_approval:boolean;owner_approved_version:string|null}
function approved(t:Pending,fresh:Candidate){
  if(t.version!==fresh.version||+t.due_at!==+fresh.due)return false
  if(fresh.needsApproval)return !!fresh.reason&&t.owner_approved_version===fresh.version
  return fresh.reason===null
}
const changed="კვირის გეგმა ან მასალა შეიცვალა. გადაამოწმე ახალი ვერსია."
const missed="გამოქვეყნების დრო გავიდა. შეარჩიე ახალი დრო."
const failed="Instagram-ზე გაგზავნა ვერ მოხერხდა. შეამოწმე კავშირი და მასალა."
const unknown="Instagram-ის პასუხი ვერ დავადასტურეთ. ხელახლა გაგზავნამდე გვერდი გადაამოწმე."
const missing="სურათის მომზადება ვერ მოხერხდა. შეამოწმე ფაილი."
const late=15*60_000
const hash=(s:Buffer|string)=>createHash("sha256").update(s).digest()
const now=async(db:PoolClient)=>(await db.query<{at:Date}>("SELECT clock_timestamp() AS at")).rows[0]!.at

async function snapshot(db:PoolClient,p:Pilot,item:Candidate,previous?:string){
  const {assetIds,kind,caption}=item
  if(kind==="image"?assetIds.length!==1:kind!=="carousel"||assetIds.length<2||assetIds.length>5)return null
  if(new Set(assetIds).size!==assetIds.length||[...caption].length>2200)return null
  const originals=(await db.query<{id:string;content:Buffer}>(`SELECT id,content FROM weekly_post_assets
    WHERE run_id=$1 AND post_key=$2 ORDER BY slot FOR SHARE`,[item.runId,item.key])).rows
  if(originals.length!==assetIds.length||originals.some((x,i)=>assetIds[i]!==x.id))return null
  const images:Buffer[]=[]
  for(const original of originals){
    const frame=sharp(original.content,{limitInputPixels:20_000_000,failOn:"warning"}).rotate()
    const meta=await frame.metadata()
    const height=kind==="carousel"?1080:Math.max(566,Math.min(1350,Math.round(1080*meta.height/meta.width)))
    images.push(await frame.resize(1080,height,{fit:"contain",background:"#fff"})
      .flatten({background:"#fff"}).jpeg({quality:90}).toBuffer())
  }
  const fingerprint=hash(JSON.stringify([kind,caption,images.map(bytes=>hash(bytes).toString("hex"))]))
  if(previous){
    const old=(await db.query<{state:string}>(`SELECT state FROM direct_channel_jobs WHERE owner_id=$1 AND brand_id=$2
      AND id=$3 AND channel='instagram' AND destination_id=$4 AND state IN ('draft','waiting') AND fingerprint=$5 FOR UPDATE`,
      [...ids(p),previous,p.instagram!.id,fingerprint])).rows[0]
    if(!old)return null
    if(old.state==="draft")return previous
    // Revoke the unpublished container's fetch links. Its receipt is never reused.
    await db.query("UPDATE direct_channel_jobs SET state='failed',updated_at=clock_timestamp() WHERE id=$1",[previous])
  }
  const job=randomUUID()
  await db.query(`INSERT INTO direct_channel_jobs(owner_id,brand_id,id,channel,destination_id,label,kind,caption,fingerprint)
    VALUES($1,$2,$3,'instagram',$4,$5,$6,$7,$8)`,
    [...ids(p),job,p.instagram!.id,"@"+p.instagram!.username,kind,caption,fingerprint])
  for(const [slot,image] of images.entries())await db.query(
    "INSERT INTO direct_channel_files(job_id,slot,link_key,image) VALUES ($1,$2,$3,$4)",
    [job,slot,randomBytes(32).toString("base64url"),image])
  return job
}

// A new editorial request may arrive after scheduling. Re-use a preview only
// when its exact caption and media match. Never extend consent across versions.
async function requestDecision(db:PoolClient,p:Pilot,t:Pending,c:Candidate){
  await db.query("SAVEPOINT new_decision")
  try{
    const job=await snapshot(db,p,c,t.job_id)
    if(job)await db.query(`UPDATE ig_autopilot_items SET state='held',awaiting_approval=true,
      version=$2,reason=$3,title=$4,job_id=$5,owner_approved_at=NULL,owner_approved_version=NULL,
      mail_claimed_at=NULL,mail_failed=false,updated_at=clock_timestamp() WHERE id=$1`,
      [t.id,c.version,c.reason,c.title,job])
    await db.query("RELEASE SAVEPOINT new_decision")
    return !!job
  }catch{
    await db.query("ROLLBACK TO SAVEPOINT new_decision")
    await db.query("RELEASE SAVEPOINT new_decision")
    return false
  }
}

async function hold(db:PoolClient,id:string,reason:string){
  await db.query(`UPDATE ig_autopilot_items SET state='held',reason=$2,awaiting_approval=false,updated_at=clock_timestamp()
    WHERE id=$1 AND (state IN ('queued','review') OR awaiting_approval)`,[id,reason])
}

async function collect(input:Input){
  const {pool,pilot:p,candidates=weeklyCandidates}=input
  return transaction(pool,async db=>{
    const args=ids(p)
    await db.query(`INSERT INTO ig_autopilot(owner_id,brand_id,heartbeat_at) VALUES($1,$2,clock_timestamp())
      ON CONFLICT(owner_id,brand_id) DO UPDATE SET heartbeat_at=clock_timestamp()`,args)
    const a=await delegation(db,p,true)
    // A terminated tick may have sent the public POST. Never repeat it.
    await db.query(`UPDATE direct_channel_jobs j SET state='unknown',updated_at=clock_timestamp()
      FROM ig_autopilot_items t WHERE t.owner_id=$1 AND t.brand_id=$2 AND t.job_id=j.id
      AND t.state='sending' AND j.state='publishing'`,args)
    await db.query(`UPDATE ig_autopilot_items SET state='unknown',reason=$3,updated_at=clock_timestamp()
      WHERE owner_id=$1 AND brand_id=$2 AND state='sending'`,[...args,unknown])
    if(!a||a.mode==="manual")return []
    if(!a.valid){
      await db.query(`UPDATE ig_autopilot SET mode='manual',revision=revision+1,bound_at=NULL,destination_id=NULL
        WHERE owner_id=$1 AND brand_id=$2`,args)
      await db.query(`UPDATE ig_autopilot_items SET state='held',reason=$3,awaiting_approval=false,recheck_requested=false,updated_at=clock_timestamp()
        WHERE owner_id=$1 AND brand_id=$2 AND (state IN ('queued','review') OR awaiting_approval OR recheck_requested)`,
        [...args,"წვდომა შეიცვალა. გადაამოწმე გამოწერა და Instagram-ის კავშირი."])
      return []
    }
    const at=await now(db)
    const plan=await candidates(db,p.ownerId,p.brandId,a.since,at)
    const rechecks=(await db.query<{id:string;source_run:string;source_key:string;due_at:Date}>(`UPDATE ig_autopilot_items
      SET recheck_requested=false,reason=$3,updated_at=clock_timestamp()
      WHERE owner_id=$1 AND brand_id=$2 AND recheck_requested AND created_at>=$4
      RETURNING id,source_run,source_key,due_at`,[...args,changed,a.since])).rows
    for(const item of plan){
      const retry=rechecks.find(r=>r.source_run===item.runId&&r.source_key===item.key&&+r.due_at===+item.due)
      // Allow time to attach images. An owner decision is never deferred.
      if(!retry&&item.awaitingMedia&&+item.due-+at>2*60*60_000)continue
      if(!retry&&(await db.query(`SELECT 1 FROM ig_autopilot_items WHERE owner_id=$1 AND brand_id=$2 AND
         ((source_run=$3 AND source_key=$4) OR (due_at=$5 AND source_key=$4))`,
        [...args,item.runId,item.key,item.due])).rowCount)continue
      let reason=item.due<=at?missed:item.reason
      const decision=item.needsApproval===true&&!!reason&&item.due>at
      let job:string|null=null
      if(!reason||decision){
        await db.query("SAVEPOINT prepare_item")
        try{
          job=await snapshot(db,p,item)
          if(!job)reason=missing
        }catch{
          await db.query("ROLLBACK TO SAVEPOINT prepare_item")
          reason=missing
        }
        await db.query("RELEASE SAVEPOINT prepare_item")
      }
      const state=reason?"held":a.mode==="weekly"?"review":"queued"
      const waiting=decision&&!!job
      if(retry){
        await db.query(`UPDATE ig_autopilot_items SET state=$2,version=$3,title=$4,job_id=$5,reason=$6,
          awaiting_approval=$7,mail_claimed_at=NULL,mail_failed=false,updated_at=clock_timestamp() WHERE id=$1`,
        [retry.id,state,item.version,item.title,job,reason,waiting])
        continue
      }
      await db.query(`INSERT INTO ig_autopilot_items(owner_id,brand_id,id,source_run,source_key,version,title,due_at,state,job_id,reason,awaiting_approval)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,[...args,randomUUID(),item.runId,item.key,item.version,item.title,item.due,
        state,job,reason,waiting])
    }
    const pending=await db.query<Pending>(`SELECT * FROM ig_autopilot_items WHERE owner_id=$1 AND brand_id=$2
      AND (state IN ('queued','review') OR awaiting_approval) ORDER BY due_at,id FOR UPDATE`,args)
    const due:Pending[]=[]
    for(const t of pending.rows){
      const fresh=plan.find(c=>c.runId===t.source_run&&c.key===t.source_key)
      const delta=at.getTime()-t.due_at.getTime()
      if(fresh?.needsApproval&&fresh.reason&&fresh.version!==t.version&&+fresh.due===+t.due_at&&delta<0&&
          await requestDecision(db,p,t,fresh))continue
      if(t.awaiting_approval){
        if(delta>=0)await hold(db,t.id,"დასტური დაგეგმილ დრომდე ვერ მივიღეთ. პოსტი არ გამოქვეყნებულა.")
        else if(!fresh||(fresh.reason!==null&&!fresh.needsApproval)||fresh.version!==t.version||+fresh.due!==+t.due_at)
          await hold(db,t.id,changed)
        continue
      }
      if(!fresh||!approved(t,fresh))await hold(db,t.id,fresh?.version===t.version&&fresh.reason||changed)
      else if(delta>late||(delta>=0&&t.state==="review"))await hold(db,t.id,missed)
      else if(t.state==="queued"&&delta>=-3*60_000)due.push(t)
    }
    return due
  })
}

async function dispatch(input:Input,t:Pending){
  const {pilot:p,pool,instagram,candidates=weeklyCandidates}=input
  const args=[...ids(p),t.job_id]
  const j=(await pool.query<Job>(`SELECT * FROM direct_channel_jobs WHERE owner_id=$1 AND brand_id=$2 AND id=$3
    AND channel='instagram' AND kind IN ('image','carousel') AND destination_id=$4`,[...args,p.instagram!.id])).rows[0]
  if(!j||!["waiting","draft"].includes(j.state))throw new Error("Unfinished upload")
  const g=(await pool.query<EncryptedConnectionContext&{account:InstagramAccount}>(`SELECT g.* FROM ig_trial_connections g
    JOIN ig_autopilot a USING(owner_id,brand_id) WHERE owner_id=$1 AND brand_id=$2 AND g.connected_at=a.bound_at
    AND g.account->>'id'=a.destination_id AND g.page_id=$3 AND a.mode<>'manual'`,[...ids(p),p.pageId])).rows[0]
  if(!g)throw new Error("Not delegated")
  const account=g.account
  const token=createConnectionContextCipher(p.key).open(g,JSON.stringify(
    ["instagram.page.v1",...ids(p),account.pageId,account.id,account.username,account.accountType]))
  // No user session is synthesized. The only authorized path is through this
  // queue entry, a live grant and an exact match to the current reviewed source.
  const db:Pick<ChannelStore,"move"|"files"|"child"|"measure">={
    files:async id=>id!==t.job_id?[]:(await pool.query<{
      slot:number;link_key:string;child_id:string|null
    }>("SELECT slot,link_key,child_id FROM direct_channel_files WHERE job_id=$1 ORDER BY slot",[id])).rows,
    child:async(id,slot,child)=>{
      if(id!==t.job_id||!/^\d+$/.test(child)||!(await pool.query(`UPDATE direct_channel_files f SET child_id=$3
        FROM direct_channel_jobs j WHERE f.job_id=$1 AND f.slot=$2 AND f.child_id IS NULL AND j.id=f.job_id
        AND j.state='preparing'`,[id,slot,child])).rowCount)throw new Error("Preparation stopped")
    },
    measure:async()=>{throw new Error("Not a metrics task")},
    move:async(id,from,to,data={})=>transaction(pool,async client=>{
      if(id!==t.job_id)return false
      const current=await delegation(client,p,true)
      const final=from==="publishing"
      const entry=await client.query<Pending>(`SELECT * FROM ig_autopilot_items WHERE owner_id=$1 AND brand_id=$2
        AND job_id=$3 AND id=$4 AND state=$5 AND version=$6 FOR UPDATE`,
        [...args,t.id,final?"sending":"queued",t.version])
      if(!entry.rowCount)return false
      if(!final&&(to==="publishing"||to==="preparing")){
        if(!current?.valid||current.mode==="manual"||!current.online)return false
        const at=await now(client)
        const fresh=(await candidates(client,p.ownerId,p.brandId,current.since,at))
          .find(c=>c.runId===t.source_run&&c.key===t.source_key)
        if(!fresh||!approved(entry.rows[0]!,fresh)||fresh.caption!==j.caption||fresh.kind!==j.kind||
          +fresh.due!==+t.due_at||+at-+t.due_at>late||(to==="publishing"&&at<t.due_at)){
          if(fresh?.needsApproval&&fresh.reason&&fresh.version!==t.version&&+fresh.due===+t.due_at&&at<t.due_at&&
              await requestDecision(client,p,t,fresh))return false
          await hold(client,t.id,changed)
          return false
        }
      }
      const updated=await client.query(`UPDATE direct_channel_jobs SET state=$5,updated_at=clock_timestamp(),
        approved_at=coalesce(approved_at,clock_timestamp()),container_id=coalesce(container_id,$6),media_id=coalesce(media_id,$7)
        WHERE owner_id=$1 AND brand_id=$2 AND id=$3 AND state=$4`,
        [...args,from,to,data.container_id??null,data.media_id??null])
      if(!updated.rowCount)return false
      const state=to==="publishing"?"sending":to==="failed"?"held":to==="published"||to==="unknown"?to:null
      if(state)await client.query(`UPDATE ig_autopilot_items SET state=$2,reason=$3,updated_at=clock_timestamp()
        WHERE id=$1`,[t.id,state,state==="held"?failed:state==="unknown"?unknown:null])
      return true
    })
  }
  const action=j.state==="draft"?"approve":!j.container_id||Date.now()<+t.due_at?"refresh":"publish"
  const result=await instagramAction({db,instagram,ig:{account,token},sharing:true,pageId:p.pageId},j,action)
  if(["busy","unavailable","disabled"].includes(result))throw new Error("Not available")
}

async function notify(input:Input){
  const {pilot:p,pool,sendEmail}=input
  // Claim once before I/O. The dashboard remains authoritative even on mail failure.
  const notices=await pool.query<{id:string;email:string;due_at:Date;state:string;awaiting_approval:boolean;job_id:string|null}>(`UPDATE ig_autopilot_items i
    SET mail_claimed_at=clock_timestamp() FROM ig_autopilot a JOIN auth_user u ON u.id=a.owner_id
    JOIN workspaces w ON w.owner_user_id=u.id JOIN brands b ON b.workspace_id=w.id AND b.id=a.brand_id
    WHERE a.owner_id=$1 AND a.brand_id=$2 AND i.owner_id=a.owner_id AND i.brand_id=a.brand_id
      AND u."emailVerified" AND a.email AND i.state IN ('held','unknown')
      AND i.acknowledged_at IS NULL AND i.mail_claimed_at IS NULL AND i.updated_at>=a.since
    RETURNING i.id,u.email,i.due_at,i.state,i.awaiting_approval,i.job_id`,ids(p))
  for(const n of notices.rows){
    try{
      const date=new Intl.DateTimeFormat("ka-GE",{timeZone:"Asia/Tbilisi",day:"numeric",month:"long",hour:"2-digit",minute:"2-digit"}).format(n.due_at)
      const message=n.awaiting_approval?"ეს პოსტი შენს დასტურს ელოდება. გადახედე და გადაწყვიტე დაგეგმილ დრომდე. დანარჩენი პოსტები საკუთარ გეგმას მიჰყვება.":
        n.state==="unknown"?"გამოქვეყნება ვერ დადასტურდა. ხელახლა გაგზავნამდე შეამოწმე Instagram.":"პოსტი შეჩერებულია. მიზეზი და შემდეგი ნაბიჯი კაბინეტში ნახე."
      const path=n.awaiting_approval&&n.job_id?"&id="+n.job_id:"#item-"+n.id
      await sendEmail({to:n.email,subject:n.awaiting_approval?"UNDA · Instagram-ის პოსტი შენს დასტურს ელოდება":"UNDA · Instagram-ზე პოსტს შენი ყურადღება სჭირდება",
        text:"@"+p.instagram!.username+" · "+date+" · თბილისი\n"+message+"\n\n"+metaOrigin+trialPath+"?panel=channels&brand="+
          encodeURIComponent(p.brandId)+path})
    }catch{
      await pool.query("UPDATE ig_autopilot_items SET mail_failed=true WHERE id=$1",[n.id])
    }
  }
}

export async function instagramTick(input:Input){
  const {pilot:p,pool}=input
  if(!pilotMatches(p))throw new Error("Not in pilot")
  const client=await pool.connect()
  const name="ig.autopilot."+p.brandId
  try{
    if(!(await client.query("SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS acquired",[name])).rows[0].acquired)return
    try{
      for(const t of await collect(input)){
        try{await dispatch(input,t)}
        catch{await transaction(pool,db=>hold(db,t.id,failed))}
      }
      await notify(input)
    }finally{await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))",[name])}
  }finally{client.release(true)}
}
