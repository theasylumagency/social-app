import { shift } from "./analytics/brand-overview"
import { VIDEO_10S_CREDITS } from "./subscriptions/catalog.mjs"

export type PlannedAsset = {
  dayOffset?: number; date?: string; format: string; videoSource?: string
  visual?: {kind?:string;source?:string;frames?:unknown[]}
  // Explicit assignments, not similarity between briefs, establish reuse.
  sharedAssetId?: string; replacementImages?: number
}
export type Schedule = {
  brand:string; week:string; items:PlannedAsset[]; covered:string[]; made:string[]
}
export function videoAllowed(available:number,reserve:number,credits:number=VIDEO_10S_CREDITS) {
  return Number.isSafeInteger(available) && Number.isSafeInteger(reserve) && reserve>=0 &&
    Number.isSafeInteger(credits) && credits>0 && available-credits>=reserve
}
const Monday=(date:string)=>shift(date,-((new Date(date).getUTCDay()+6)%7))
/** 'end' is exclusive. A forecast never posts a debit or reduces image access. */
export function illustrationReserve(schedules: Schedule[],today:string,end:string) {
  const current=Monday(today)
  const byBrand=new Map<string,Map<string,{volume:number;remaining:number}>>()
  let planned=0,forecast=0,usingCurrent=false
  for(const s of schedules){
    const weeks=byBrand.get(s.brand)??new Map<string,{volume:number;remaining:number}>()
    byBrand.set(s.brand,weeks)
    const data={volume:0,remaining:0}, jobs=new Map<string,{needed:number;open:boolean;covered:Set<number>}>()
    weeks.set(s.week,data)
    for(const [index,p] of s.items.entries()){
      const key="p"+(index+1),when=p.date??shift(s.week,p.dayOffset??0)
      if(p.format==="text"||p.visual?.kind==="none")continue
      const film=["video","video_story","reel"].includes(p.format)
      const count=film?(p.replacementImages??1):p.visual?.source==="client_original"?0:
        p.format==="carousel"?Math.max(2,p.visual?.frames?.length??0):1
      if(!Number.isSafeInteger(count)||count<=0)continue
      const jobKey=p.sharedAssetId?"shared:"+p.sharedAssetId:key
      const job=jobs.get(jobKey)??{needed:0,open:false,covered:new Set<number>()}
      job.needed=Math.max(job.needed,count)
      job.open ||= when>=today && when<end
      if(film && (s.made.includes(key)||p.videoSource==="original"))job.covered.add(0)
      if(!film)for(let slot=0;slot<count;slot++)if(s.covered.includes(key+":"+slot))job.covered.add(slot)
      jobs.set(jobKey,job)
    }
    for(const j of jobs.values()){
      data.volume+=j.needed
      if(j.open)data.remaining+=Math.max(0,j.needed-j.covered.size)
    }
    planned+=data.remaining
  }
  for(const weeks of byBrand.values()){
    const history=[...weeks].filter(([week])=>week<current).map(([,d])=>d.volume)
    const fallback=[...weeks].filter(([week])=>week>=current).map(([,d])=>d.volume)
    const basis=history.length?history:fallback
    if(!basis.length)continue
    let unknown=0
    for(let day=today;day<end;day=shift(day,1))if(!weeks.has(Monday(day)))unknown++
    if(unknown && !history.length)usingCurrent=true
    forecast+=Math.ceil(unknown*basis.reduce((n,k)=>n+k,0)/(7*basis.length))
  }
  return {planned,forecast,usingCurrent,total:planned+forecast}
}
