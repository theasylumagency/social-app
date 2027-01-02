import { createHash } from "node:crypto"
import type { PoolClient } from "pg"
import type { OrderView } from "../../lib/brand/production-order"
import type { OrderPlan } from "../../application/weekly-planning/order-types"
import { IMAGE_CREDITS } from "../../application/subscriptions/catalog.mjs"
import { movieCredits } from "../../application/weekly-planning/movie-credits"
import { movieTiming } from "../../blueprints/social/weekly-planning/movie-timing"
import type { PostAsset, PostsPayload } from "../../blueprints/social/weekly-planning/posts"

export type Hold = {fund:string; start:string|null; credits:number}
type Item = OrderPlan["work"][number] & {
  job:string
  status:"waiting"|"active"|"ready"|"failed"
  holds:Hold[]
}
export type ProductionOrder = {
  id:string;workspace:string;period:string;sandbox:boolean;checkedAt?:string;revision:string;channels:string[]
  state:"working"|"done"|"partial";activeMovie?:string
  estimate:OrderView; items:Item[];attached:OrderPlan["attached"]
}

// Recalculate from the approved, persisted timeline. Never accept a price
// from the client, count channel targets, or round the final MP4 duration.
export function studioMovieCredits(concept:string):number|null {
  let data
  try { data=JSON.parse(concept) } catch { return null }
  if(typeof data?.script!=="string")return null
  const timing=movieTiming(data.segments,data.script)
  return timing ? movieCredits(timing.seconds) : null
}

function amountFor(item:OrderPlan["work"][number]) {
  return item.type==="image" ? IMAGE_CREDITS : studioMovieCredits(item.concept)
}

export function cost(item:OrderPlan["work"][number]) {
  const amount=amountFor(item)
  if(amount===null)throw Error("Invalid approved movie timeline")
  return amount
}

export function holdsMatch(item:Item) {
  return item.holds.every(h=>Number.isSafeInteger(h.credits) && h.credits>0) &&
    item.holds.reduce((n,h)=>n+h.credits,0)===amountFor(item)
}

export function fingerprint(data:unknown) {
  return createHash("sha256").update(JSON.stringify(data,(_,v)=>
    v && typeof v==="object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0)) : v)).digest("hex")
}

// An edit can change the film without changing a word in the public copy.
// Continue to recognize the original fingerprints of untimed orders.
export function orderRevision(payload:PostsPayload,assets:PostAsset[]) {
  const scripts=payload.editorial?.scripts
  const timed=scripts && Object.values(scripts).some(s=>s?.segments!==undefined)
  // Two different scenes can have identical compact schedule previews.
  // Keep orders bound to the complete visual without hashing private notes.
  const scenes=payload.outline?.posts.map(post=>payload.editorial?.selections?.[post.creativeDirectionKey ?? ""]?.original?.frames)
  return fingerprint([payload.outline,payload.copies,assets,...(timed?[scripts]:[]),...(scenes?.some(s=>s?.length)?[scenes]:[])])
}

export function allocate(work:OrderPlan["work"],funds:readonly {fund:string;available:number;allowance_start:Date|null}[]) {
  const buckets=funds.filter(b=>b.fund!=="demo").map(b=>({...b}))
  return work.map(item=>{
    let need:number=cost(item)
    const holds:Hold[]=[]
    for(const b of buckets){
      if(need===0)break
      const credits=Math.min(b.available,need)
      if(credits>0)holds.push({fund:b.fund,start:b.allowance_start?.toISOString()??null,credits})
      need-=credits
      b.available-=credits
    }
    if(need!==0)throw Error("Insufficient wallet")
    return holds
  })
}

export async function saveOrder(c:PoolClient,runId:string,order:ProductionOrder){
  if(order.items.every(j=>j.status==="failed" || j.status==="ready"))
    order.state=order.items.every(j=>j.status==="ready")?"done":"partial"
  const result=await c.query(`UPDATE weekly_planning_events SET payload=$3::jsonb
    WHERE run_id=$1 AND kind='studio-order' AND payload->>'id'=$2 AND payload->>'state'='working'`,
    [runId,order.id,JSON.stringify(order)])
  if(result.rowCount!==1)throw Error("Order changed")
}

// No provider prompt, reference, funding source or private task is client-visible.
export function projection(order:ProductionOrder):OrderView{
  const media:OrderView["media"]=order.attached.map(({postKey,slot,id})=>({
    postKey,slot,kind:"image",url:"/cabinet/brand?orderAsset="+id
  }))
  let spent=0,finished=0
  for(const item of order.items){
    if(item.status==="failed" || item.status==="ready")finished++
    if(item.status!=="ready")continue
    spent+=cost(item)
    if(item.type==="image" && !item.targets.length){
      for(const film of order.items)if(film.type==="movie" && film.references.includes(item.id))
        for(const target of film.targets)media.push({postKey:target.postKey,slot:1+film.references.indexOf(item.id),
          kind:"image",reference:true,url:"/cabinet/brand?visual=asset&id="+item.job})
    }
    for(const target of item.targets)media.push({...target,kind:item.type==="image"?"image":"video",
      url:item.type==="image"?"/cabinet/brand?visual=asset&id="+item.job:"/cabinet/brand?orderMovie="+item.job})
  }
  const blocked=order.items.filter(j=>j.status==="failed" && j.targets.length).map(j=>{
    const positions=j.targets.map(t=>Number(t.postKey.slice(1))).join(", ")
    return "პოსტი №" + positions + " · " + (j.type==="movie"?"ვიდეო ვერ მომზადდა.":"სურათი №"+(j.targets[0]!.slot+1)+" ვერ მომზადდა.")
  })
  const activity:OrderView["activity"]=order.items.some(t=>t.type==="movie" && t.status==="active")?"movie"
    :order.items.some(t=>t.type==="image" && t.status==="active")?"images":"waiting"
  return {...order.estimate,quoted:"",state:order.state,blocked,finished,spent,media:media.sort((a,b)=>a.slot-b.slot),
    ...(order.state==="working"?{activity}:{})}
}
