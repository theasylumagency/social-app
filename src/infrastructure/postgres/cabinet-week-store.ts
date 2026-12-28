import {approveCabinetVideos,videoOverview} from "./weekly-video-store"
import {converse,discussion,reviseOutline,DiscussionConflict} from "./cabinet-discussion-store"
import {createHash} from "node:crypto"
import type {Pool} from "pg"
import {currentWeek} from "../../application/dashboard/model"
import {shift} from "../../application/analytics/brand-overview"
import {type StrategyScreen} from "../../lib/brand/strategy"
import {carryWeek,type StudyResult} from "../../lib/brand/initial-study"
import {formats,localDate,permittedWeek,recommend,type WeekAction,type Outline,type Revision,type WeekScreen} from "../../lib/brand/week"
import {cabinetStrategy,StrategyConflict} from "./cabinet-strategy-store"
import {overviewAccounts} from "./overview-store"
import type {PostSchedule} from "../../blueprints/social/weekly-planning/posts"

const hash=(x:unknown)=>createHash("sha256").update(JSON.stringify(x)).digest("hex")
export class WeekInputError extends Error {}
export async function cabinetWeek(pool:Pool,owner:string,brand:string,start:string,cmd:WeekAction,now=new Date(),
  getStrategy:(...args:Parameters<typeof cabinetStrategy>)=>Promise<StrategyScreen|null>=cabinetStrategy):Promise<WeekScreen|null>{
  if(!permittedWeek(start,now))throw new WeekInputError()
  const thisWeek=currentWeek(now),today=localDate(now),past=start<thisWeek
  const strategy=await getStrategy(pool,owner,brand,{action:cmd.action==="discuss"?"inspect":"read"},undefined,now)
  if(!strategy)return null
  const db=await pool.connect()
  try{
    await db.query("BEGIN")
    const args=[owner,brand,start]
    await db.query("SELECT id FROM workspaces WHERE owner_user_id=$1 AND id=(SELECT workspace_id FROM brands WHERE id=$2) FOR UPDATE",[owner,brand])
    const live=(await db.query<{name:string}>(`SELECT coalesce(p.name,'ბრენდი') name
      FROM brands b JOIN workspaces w ON w.id=b.workspace_id LEFT JOIN brand_profiles p ON p.brand_id=b.id
      JOIN billing_access c ON c.workspace_id=w.id AND c.state='approved'
        AND c.demo_expired_at IS NULL AND c.demo_refund_at IS NULL AND c.cycle_end>now()
      WHERE w.owner_user_id=$1 AND b.id=$2 AND NOT coalesce(p.archived,false) FOR UPDATE OF b,w`,[owner,brand])).rows[0]
    if(!live){await db.query("ROLLBACK");return null}
    const last=(await db.query(`SELECT id::text FROM cabinet_strategy_events WHERE actor_id=$1 AND brand_id=$2 ORDER BY cabinet_strategy_events.id DESC LIMIT 1`,[owner,brand])).rows[0]
    const accounts=await overviewAccounts(db,owner,brand)
    const available=[...new Set(accounts.map(a=>a.channel))]
    if(last?.id!==strategy.archive[0]?.id||hash(available)!==hash(strategy.frame.channels))throw new StrategyConflict()
    const revisions=async()=>(await db.query<Revision>(`SELECT id::text,reason,body,source,accepted,created_at AS date
      FROM cabinet_week_versions WHERE owner_id=$1 AND brand_id=$2 AND week_start=$3::date
      ORDER BY cabinet_week_versions.id DESC LIMIT 40`,args)).rows
    let changes=await revisions()
    const previous=(await db.query<{body:Outline}>(`SELECT body FROM cabinet_week_versions
      WHERE owner_id=$1 AND brand_id=$2 AND week_start=$3::date-7 ORDER BY id DESC LIMIT 1`,args)).rows[0]?.body
    const history=(await db.query<{date:string}>(`SELECT DISTINCT week_start::text AS date FROM (
      SELECT week_start FROM cabinet_week_versions WHERE owner_id=$1 AND brand_id=$2
      UNION SELECT week_start FROM weekly_planning_runs WHERE owner_user_id=$1 AND brand_id=$2 AND status IN ('ready','approved')
      UNION SELECT week_start FROM weekly_briefs WHERE updated_by=$1 AND brand_id=$2
      ) t ORDER BY date DESC`,[owner,brand])).rows.map(r=>r.date)
    const notes=(await db.query<{period:string;body:string}>(`SELECT period,body FROM brand_work_notes
      WHERE brand_id=$1 AND section='week' ORDER BY period DESC`,[brand])).rows
    const brief=(await db.query(`SELECT objective FROM weekly_briefs WHERE updated_by=$1 AND brand_id=$2 AND week_start=$3`,args)).rows[0]
    const old=(await db.query<{id:string;objective:string;rationale:string;outline:PostSchedule|null;studio:boolean}>(`
      SELECT r.id,r.payload#>>'{objective,objective}' AS objective,r.payload#>>'{objective,rationale}' AS rationale,
      t.payload->'outline' AS outline,
        (r.status='approved' AND t.approved_at IS NOT NULL AND t.approved_by_user_id=r.owner_user_id
          AND t.payload#>'{editorial,confirmation}' IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM weekly_planning_runs n WHERE n.brand_id=r.brand_id
            AND n.week_start=r.week_start AND n.version>r.version)) AS studio
        FROM weekly_planning_runs r LEFT JOIN weekly_post_batches t ON t.run_id=r.id AND t.status='ready'
      WHERE r.owner_user_id=$1 AND r.brand_id=$2 AND r.week_start=$3 AND r.status IN ('approved','ready')
      ORDER BY (r.status='approved') DESC,r.version DESC LIMIT 1`,args)).rows[0]
    let legacy:Outline|null=old?{strategy:null,goal:"",priority:"awareness",signal:"views",brief:"",stage:0,focus:old.objective||"კვირის ჩანაწერი",
      basis:old.outline?.cadenceReason||old.rationale||"",watch:"",deferred:[],items:(old.outline?.posts??[]).flatMap(post=>post.channels.map(c=>({
        date:shift(start,post.dayOffset),title:post.title,channel:c.channel,format:post.format,why:post.why||c.reason,
        ...(post.visual?.kind==="video"?{videoSource:post.visual.source==="illustrative"?"illustrative" as const:"original" as const}:{})
      }))).filter(p=>Object.hasOwn(formats,p.format))}:null
    // Only attribute publication when the exact run, placement and channel
    // have a positive delivery result. Aggregate metrics are never proof.
    const published=past?(await db.query<NonNullable<WeekScreen["published"]>[number]>(`SELECT DISTINCT ON (i.id)
        t.payload #>> ARRAY['outline','posts',(substring(i.post_key from 2)::int-1)::text,'title'] AS title,
        i.channel,coalesce(r.published_at,c.published_at) AS date
      FROM weekly_planning_runs w JOIN weekly_post_batches t ON t.run_id=w.id
      JOIN social_publication_inputs i ON i.source_weekly_run_id=w.id AND i.brand_id=w.brand_id
      JOIN social_content_schedules s ON s.publication_input_id=i.id AND s.channel=i.channel AND s.brand_id=i.brand_id
      JOIN social_publish_attempts a ON a.schedule_id=s.id AND a.channel=i.channel
      JOIN social_publish_results r ON r.attempt_id=a.id
      LEFT JOIN social_publish_reconciliations c ON c.attempt_id=a.id AND c.status='publicationFound'
      WHERE w.owner_user_id=$1 AND w.brand_id=$2 AND w.week_start=$3
        AND (r.status='published' OR c.id IS NOT NULL) AND coalesce(r.published_at,c.published_at) IS NOT NULL
      ORDER BY i.id,date`,args)).rows:[]
    let proposal=past?null:recommend(strategy,start,today,live.name,previous)
    // Only offer a study as the first paid week's starting point. The
    // approval and connected-channel checks below also apply to this draft.
    // F1 already has a planning row for this week when the customer upgrades.
    // Only that exact row can be adopted. Keep unrelated plans as history.
    const firstWeek=!history.length||(history.length===1&&history[0]===start&&changes[0]?.source==="suggested")
    const firstF1=old&&!changes.length&&history.length===1&&history[0]===start
    if(proposal&&!old?.studio&&start===thisWeek&&strategy.archive.length&&(firstWeek||firstF1)){
      const original=(await db.query<{result:StudyResult}>(`SELECT s.result FROM free_studies s
        JOIN brand_profiles p ON p.brand_id=s.brand_id
        WHERE s.owner_id=$1 AND s.brand_id=$2 AND s.status='ready' AND (
          ($3::boolean AND s.result->>'engine' IS NULL AND p.updated_at=s.completed_at) OR
          (s.result->>'engine'='f1' AND s.input#>>'{flow,id}'=$4 AND s.result->>'start'=$5
            AND p.updated_at<=s.completed_at))`,[owner,brand,firstWeek,old?.id??null,start])).rows[0]?.result
      const plan=strategy.current?.plan??strategy.draft
      if(original&&plan&&plan.priority===original.plan.priority&&plan.format===original.plan.format&&
        plan.topic===original.plan.topic&&plan.brief===original.plan.brief){
        proposal=carryWeek(original,start,today,available,proposal.strategy,changes[0]?.body)
        if(original.engine==="f1")legacy=null
      }
    }
    // A completed reviewed team week is authoritative over a generic system
    // suggestion. Never replace a separate human edit or approval on read.
    const teamWeek=!!(old?.studio && old.outline && legacy && proposal && start===thisWeek)
    if (teamWeek && proposal && legacy && old?.outline) {
      proposal={...proposal,focus:old.objective,items:legacy.items,basis:old.outline.cadenceReason,
        comparison:old.outline.channelReason,preparation:old.outline.summary,deferred:[]}
      legacy=null
    }
    const useTeam=teamWeek && (!changes.length || changes[0]?.source==="suggested" && !changes[0].accepted)
    const saved=()=>useTeam && (!changes.length || changes[0]?.source==="suggested")?proposal:changes[0]?.body??legacy
    const motion=await videoOverview(db,owner,brand,start)
    const proposalKey=()=>hash([owner,brand,start,today,changes[0]?.id,proposal,strategy.version,accounts,old?.objective,
      motion?.production.aiVideo,motion?.production.instagramVideoStory,motion?.production.videoCredits,old?.studio?old.id:null])
    const append=async(source:Revision["source"],body:Outline,reason:string,accepted=false)=>{
      if(source!=="reviewed"){
        // Lock only the referenced originals, including when an edited plan is approved.
        const clips=[...new Set(body.items.flatMap(p=>p.date>=today&&p.videoId?[p.videoId]:[]))]
        if(clips.length){
          if(!motion||body.items.some(p=>p.videoId&&(p.videoSource!=="original"||!["video","reel","video_story"].includes(p.format))))
            throw new WeekInputError()
          const owned=await db.query(`SELECT id FROM brand_videos WHERE owner_id=$1 AND brand_id=$2
            AND id=ANY($3::uuid[]) FOR KEY SHARE`,[owner,brand,clips])
          if(owned.rowCount!==clips.length)throw new WeekInputError()
        }
      }
      await db.query(`INSERT INTO cabinet_week_versions(owner_id,brand_id,week_start,source,body,reason,accepted)
        VALUES($1,$2,$3,$4,$5,$6,$7)`,[...args,source,body,reason,accepted])
      changes=await revisions()
      // A matching studio batch already queued these exact, reviewed scenes.
      // A cabinet edit is a separate version and requires its own approval.
      const sameReviewedWeek=teamWeek && proposal && hash(body.items)===hash(proposal.items) && body.focus===proposal.focus
      if(accepted&&motion&&!sameReviewedWeek)await approveCabinetVideos(db,owner,brand,start,changes[0]!.id,body)
    }
    // Persist a working outline only for a current approved strategy. Never
    // backfill old weeks or turn a preview into evidence of publication.
    if(cmd.action==="read"&&start===thisWeek&&proposal?.strategy&&!saved()&&available.length)
      await append("suggested",proposal,"მოქმედი სტრატეგიის მიხედვით მომზადებული მონახაზი")
    if(cmd.action==="discuss"){
      const plan=saved()??proposal
      if(!plan||past||!proposal)throw new DiscussionConflict()
      const editable=!!plan.goal&&!!available.length&&plan.strategy===proposal.strategy&&
        (plan.strategy!==null||plan.goal===proposal.goal)&&!plan.items.some(p=>p.date>=today&&!available.includes(p.channel))
      const update=await converse(db,[owner,brand,start],proposalKey(),cmd,{
        kind:"week",plan,start,today,item:null,editable,canAccept:editable&&!!plan.strategy&&!changes[0]?.accepted&&!(useTeam && plan===proposal)
      })
      if(update){
        if(!editable)throw new DiscussionConflict()
        const changed=reviseOutline(plan,update)
        await append("edited",changed,update.reason,update.change.kind==="acceptWeek")
      }
    }else if(cmd.action!=="read"){
      if(cmd.version!==proposalKey())throw new StrategyConflict()
      const plan=saved()??proposal
      if(!plan)throw new WeekInputError()
      if(cmd.action==="review"&&past)await append("reviewed",plan,cmd.reason)
      else if(cmd.action==="refresh"&&proposal){
        const items=[...plan.items.filter(p=>p.date<today),...proposal.items]
        await append("edited",{...proposal,items,basis:cmd.reason,comparison:""},cmd.reason)
      }
      else if(cmd.action==="edit"&&proposal){
        const items=cmd.edit.items
        if(plan.strategy!==proposal.strategy||!plan.goal)throw new StrategyConflict()
        if(items.some(p=>p.date>=today&&!available.includes(p.channel)))
          throw new WeekInputError()
        const frozen=(list:Outline["items"])=>list.filter(p=>p.date<today).map(p=>[p.date,p.channel,p.title,p.format,p.why,p.videoSource,p.videoId])
        if(hash(frozen(items))!==hash(frozen(plan.items)))throw new WeekInputError()
        await append("edited",{...plan,...cmd.edit,basis:cmd.reason,deferred:[],comparison:"",preparation:""},cmd.reason)
      }else throw new WeekInputError()
    }
    const plan=saved()??proposal
    const review=strategy.archive.find(r=>r.kind==="review"&&r.frame.weeks.at(-1)?.date===shift(start,6))
    const measurement=(review?.frame??strategy.frame).weeks.find(w=>w.date===shift(start,6))??null
    const prior=[...new Set([...history,...notes.map(n=>n.period),...strategy.frame.weeks.filter(w=>w.posts!==null||w.views!==null||w.engagement!==null).map(w=>shift(w.date,-6))])]
      .filter(d=>permittedWeek(d,now)&&d<thisWeek).sort().reverse()
    const video=cmd.action==="discuss"&&motion?await videoOverview(db,owner,brand,start):motion
    const historyOfDiscussion=await discussion(db,[owner,brand,start],plan)
    await db.query("COMMIT")
    return {...(video?{motion:video}:{}),discussion:historyOfDiscussion,accepted:!!changes[0]?.accepted||!!(useTeam&&plan===proposal),start,today,thisWeek,available,published,version:proposalKey(),plan,proposal,changes,legacy:!!old&&!plan?.goal,
      notes:[brief?.objective,notes.find(n=>n.period===start)?.body].filter(Boolean).join("\n\n"),
      conclusion:changes.find(r=>r.source==="reviewed")?.reason??"",measurement,assessment:review?.assessment?.why??"",prior,
      otherStrategy:!!proposal&&!!plan&&(proposal.strategy!==plan.strategy||(!plan.strategy&&plan.goal!==proposal.goal)||plan.items.some(i=>i.date>=today&&!available.includes(i.channel))||(!plan.items.length&&!!plan.deferred.length&&!!available.length)),
      pendingChange:!!strategy.current&&!!strategy.draft}
  }catch(error){await db.query("ROLLBACK");throw error}finally{db.release()}
}
