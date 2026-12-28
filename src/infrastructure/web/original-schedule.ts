import type { Pool } from "pg"
import { betaMember } from "../../lib/auth/beta"
import { ChannelStore, type Job } from "../postgres/channel-store"
import { metaPilots, type Pilot } from "../meta/pilot"
import { shareInstagram, instagramConfig } from "../meta/channel-config"
import { createFacebook } from "../meta/facebook"
import { facebookReelProvider } from "../meta/facebook-reel"
import { instagramProvider } from "../meta/instagram"
import { channelAction } from "./channel-actions"

type Due = Pick<Job,"id"|"state"> & {brand_id:string; schedule_revision:string}

// A short polling lease avoids starving later jobs. The compare-and-set
// transition inside channelAction (not the lease) authorizes each write.
async function nextDue(pool:Pool, owner:string) {
  await pool.query(`UPDATE direct_channel_jobs SET
      state=CASE WHEN state IN ('publishing','processing') THEN 'unknown' ELSE 'failed' END,
      approved_at=coalesce(approved_at,clock_timestamp()),updated_at=clock_timestamp()
    WHERE owner_id=$1 AND scheduled_at IS NOT NULL AND (
      (state='draft' AND scheduled_at<=now()-interval '15 minutes') OR
      (state IN ('preparing','publishing') AND updated_at<=now()-interval '5 minutes') OR
      (state='waiting' AND approved_at<=now()-interval '30 minutes') OR
      (state='processing' AND updated_at<=now()-interval '24 hours'))`,[owner])
  return (await pool.query<Due>(`WITH due AS (
    SELECT id FROM direct_channel_jobs WHERE owner_id=$1 AND source_video IS NOT NULL
      AND scheduled_at<=now() AND next_check_at<=now() AND state IN ('draft','waiting','processing')
      ORDER BY next_check_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
    ) UPDATE direct_channel_jobs j SET next_check_at=clock_timestamp()+interval '30 seconds'
      FROM due WHERE j.id=due.id RETURNING j.id,j.brand_id,j.schedule_revision,j.state`,[owner])).rows[0]
}

async function dispatch(pool:Pool,due:Due,pilot:Pilot,transport:typeof fetch){
  const store=ChannelStore.forDelivery(pool,pilot.key,pilot.ownerId,pilot.brandId,due.id,due.schedule_revision)
  const job=await store.get()
  if(!job?.source_video||!job.scheduled_at||job.state!==due.state||job.schedule_revision!==due.schedule_revision)return false
  const fb=await store.page()
  if(!fb||fb.page.id!==pilot.pageId||fb.page.businessId!==pilot.graph.businessId)return false
  const sharing=shareInstagram()
  const ig=job.channel==="instagram"?await store.connection():null
  if(job.channel==="instagram"){
    const expected=pilot.instagram?.username??(pilot.pageId==="1549294398259662"?"unda_pro":"")
    const config=instagramConfig(pilot)
    if(!ig||!sharing||!expected||!/^[1-9]\d{0,31}$/.test(config)||
        ["1493160016340974","1133523323058693","1157543387094052"].includes(config)||
        ig.account.username.toLowerCase()!==expected.toLowerCase()||
        (pilot.instagram&&ig.account.id!==pilot.instagram.id)||
        (job.kind==="video_story"&&!pilot.instagram?.businessVerified))return false
  }
  const {version,appSecret}=pilot.graph
  const result=await channelAction({db:store.db,fb,ig,sharing,graph:createFacebook(pilot.graph,transport),
    instagram:instagramProvider(version,transport,appSecret),facebook:facebookReelProvider(version,transport,appSecret)},
    job,job.state==="draft"?"approve":job.state==="waiting"?"publish":"refresh")
  return result!=="unavailable"&&result!=="disabled"
}

export async function runOriginalSchedule(pool:Pool,transport:typeof fetch=fetch){
  if(process.env.UNDA_ACCESS_MODE!=="closed-beta")return
  const pilots=metaPilots()
  const owner=pilots[0]?.ownerId
  if(!owner||!betaMember(owner))return
  const due=await nextDue(pool,owner)
  if(!due)return
  const pilot=pilots.find(p=>p.brandId===due.brand_id&&p.ownerId===owner)
  if(pilot&&await dispatch(pool,due,pilot,transport))return
  // Missing access or an invalid destination blocks only this post. A
  // processing receipt is never retried or classified as a failed write.
  await pool.query(`UPDATE direct_channel_jobs SET state='failed',approved_at=coalesce(approved_at,clock_timestamp()),
    updated_at=clock_timestamp() WHERE id=$1 AND owner_id=$2 AND brand_id=$3 AND schedule_revision=$4
      AND state=$5 AND state IN ('draft','waiting') AND scheduled_at IS NOT NULL`,
    [due.id,owner,due.brand_id,due.schedule_revision,due.state])
}
