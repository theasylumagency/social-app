import type { PostsBatch } from "../../blueprints/social/weekly-planning/posts"
import { authorScenes } from "../../blueprints/social/weekly-planning/author-scenes"
import type { PlanningRun, PreparationItem } from "../../blueprints/social/weekly-planning/model"
import { SOCIAL_CHANNEL_NAMES } from "../../core/domain/operating-policy"

/** A presentation of the actual scheduled placements, never a second schedule.
 * Only the owner-facing projection crosses the server/client boundary. */
export type OutlineDocument = {
  version: 1
  brand: string
  week: string
  goal: string
  lead: string
  ideas?: number
  channels: {channel:string; reason:string; count:number}[]
  editor?: {result:string; comparison:string; unresolved?:string; additional?:string}
  items: {postKey?:string;channel:string; date:string; title:string; format:string; why:string; visual?:string; scenes?:string[]; signal?:string; sharedWith?:string[]; needs?:string[]}[]
  review?: string[]
}

export type WorkProgress = { stage:string; detail:string; phase:"outline"|"copy" }
export type OutlineView = { presentation?:OutlineDocument; progress?:WorkProgress }

// A visible checkpoint is a saved result, never a guess based on elapsed time.
export function workProgress(batch:PostsBatch):WorkProgress {
  const p=batch.payload, work=p.editorial
  if (p.studioReviewed || batch.step==="writing" || batch.step==="review") {
    const count=Object.keys(p.copies).length, total=p.outline?.posts.length ?? 0
    return {phase:"copy", stage:batch.step==="review"?"რედაქტორი ამოწმებს ტექსტებს":"არხების სპეციალისტები წერენ ტექსტებს",
      detail:total?"მომზადებულია "+count+" ტექსტი "+total+"-დან.":"მონახაზები შენახულია."}
  }
  const stage=(stage:string,detail:string):WorkProgress=>({phase:"outline",stage,detail})
  if (p.pendingFactReview) return stage("რედაქტორი ამოწმებს ფაქტებს",
    "განრიგი შენახულია. რედაქტორი წყაროებს ადარებს მონახაზებს და აზუსტებს, რა უნდა გკითხოთ.")
  if (!work && !p.channelPlan) return stage("რედაქტორი ამზადებს დავალებას","გუნდი შეთანხმებულ მიზანს და თითოეული არხის აუდიტორიას ეყრდნობა.")
  if (work && !work.confirmation) {
    const writing=work.authorWeek
    if (writing) {
      if (!writing.strategies) return stage("გუნდი აზუსტებს თითოეული გვერდის სტრატეგიას","ვის შეიძლება დააინტერესოს გვერდმა და რატომ?")
      const channel=work.active.find(c=>!writing.pages[c])
      if(channel) {
        const name=SOCIAL_CHANNEL_NAMES[channel]
        if(writing.previous.length && !writing.reflections[channel])return stage(name+" · ავტორი წინა კვირას კითხულობს","გუნდი უბრუნდება წინა კვირის ტექსტებსა და კადრებს.")
        return writing.sketches[channel]
          ? stage(name+" · ავტორი ამზადებს პოსტებს","ავტორი ამუშავებს შერჩეულ ამბებს, ტექსტებსა და კადრებს.")
          : stage(name+" · ავტორი ამზადებს მონახაზებს","თითოეული ქსელის ავტორი დამოუკიდებლად მუშაობს.")
      }
      if(!work.opinion)return stage("გუნდი კითხულობს კვირის ფიდებს","ავტორებმა პოსტების პირველი ვერსიები დაასრულეს.")
    }
    if (!work.ideas) return stage("კრეატიული დირექტორი არჩევს იდეებს","რედაქტორმა არხების დავალებები მოამზადა.")
    const ready=work.active.filter(c=>work.first[c]).map(c=>SOCIAL_CHANNEL_NAMES[c])
    if (ready.length<work.active.length) return stage("არხების სპეციალისტები არჩევენ თემებსა და ფორმატებს",
      ready.length?"პირველი არჩევანი მზადაა · "+ready.join(", "):"კრეატიულმა დირექტორმა გუნდს "+work.ideas.length+" იდეა შესთავაზა.")
    if (!work.opinion) return stage("კრეატიული დირექტორი ეცნობა არხების გეგმებს","სპეციალისტებმა პირველი არჩევანი დამოუკიდებლად გააკეთეს.")
    if (!work.assignment) return stage("რედაქტორი ადარებს არხების გეგმებს","გუნდი ამოწმებს, რომელი მასალა შეიძლება რამდენიმე არხს გამოადგეს.")
    return stage("გუნდი აზუსტებს საბოლოო არჩევანს","სპეციალისტები რედაქტორისა და კრეატიული დირექტორის მოსაზრებებს განიხილავენ.")
  }
  if (p.scheduleProgress || p.team?.complete || p.creative) return stage("გუნდი ადგენს განრიგს",
    p.scheduleProgress?.posts.length?"განრიგში შეტანილია "+p.scheduleProgress.posts.length+" მონახაზი.":"თითოეულ იდეას არხი, ფორმატი და თარიღი უნდა შეესაბამებოდეს.")
  return stage("გუნდი ამოწმებს შერჩეულ იდეებს","ვამოწმებთ, რას სჭირდება დამატებითი წყარო ან მასალა.")
}

// Legacy models sometimes returned a sentence fragment at the prior 650-character
// limit. Retain whole sentences, never complete an author's words on their behalf.
function prose(value?:string|null, limit=650) {
  const s=value?.trim() ?? ""
  if (s.length<limit-2 || /[.!?…]["”»)]?$/u.test(s)) return s
  const end=s.lastIndexOf(". ")
  return end<0?"":s.slice(0,end+1)
}
const unique=(list:string[])=>Array.from(new Set(list.map(x=>x.trim()).filter(Boolean)))

export function presentOutline(run:PlanningRun,batch:PostsBatch,tasks:PreparationItem[]):OutlineView {
  if (!batch.payload.studioReview || run.id!==batch.runId) return {}
  const p=batch.payload, outline=p.outline, desk=p.editorial
  if (!p.studioPause || !outline) return batch.status==="running"||batch.status==="queued"||batch.status==="failed"
    ? {progress:workProgress(batch)} : {}
  const work=desk?.confirmation
  const goal=run.payload.plan?.objective.objective ?? run.payload.objective?.objective ?? ""
  const entries=outline.posts.flatMap((post,i)=>{
    const selected=desk?.selections?.[post.creativeDirectionKey ?? ""]
    const date=new Date(Date.parse(run.week+"T00:00:00Z")+post.dayOffset*86400000).toISOString().slice(0,10)
    const relevant=tasks.filter(t=>!t.answer && t.postKeys.includes("p"+(i+1)))
    const needs=unique([
      ...relevant.filter(t=>t.owner==="brand" && !t.invalid).map(t=>t.action),
      ...(relevant.some(t=>t.id.endsWith("-original"))?["ამ იდეისთვის საჭიროა ორიგინალი მასალა და მისი გამოყენების უფლების დადასტურება."]:[]),
    ])
    const visual=post.format==="text"?"":prose(selected?.visualPreview)
    const scenes=authorScenes(p,post,run.brandId)
    const signal=prose(post.consideration?.boost.signal ?? selected?.signal, 280)
    return post.channels.map(({channel})=>({
      postKey:"p"+(i+1),channel,date,format:post.format,title:post.title,why:post.why,
      ...(needs.length?{needs}:{}), ...(visual?{visual}:{}), ...(signal?{signal}:{}),
      ...(scenes?{scenes}:{}),
      ...((selected?.sourceId && selected.share) ? {group:selected.sourceId}:{}),
    }))
  })
  const items=entries.sort((a,b)=>a.date.localeCompare(b.date)).map(({group,...item})=>{
    const sharedWith=group?unique(entries.filter(e=>e.group===group && e.channel!==item.channel).map(e=>e.channel)):[]
    return sharedWith.length?{...item,sharedWith}:item
  })
  const channels=(desk?.active ?? Array.from(new Set(items.map(i=>i.channel)))).map(channel=>{
    const selected=desk?.replies[channel] ?? desk?.first[channel]
    return {channel,count:items.filter(i=>i.channel===channel).length,reason:prose(selected?.reason)}
  })
  const lead=prose(work?.lead) || prose(work?.result) || goal
  const editor=work ? {result:lead===work.result?"":prose(work.result),comparison:prose(work.comparison),
    ...(work.unresolved ? work.impact?.scope==="additional" ? {additional:work.unresolved} : {unresolved:work.unresolved} : {})} : undefined
  const presentation:OutlineDocument={version:1,week:run.week,brand:run.payload.basis.payload.understanding?.name || "ბრენდი",
    goal,lead,items,channels,...(editor?{editor}:{}),...(desk?.ideas && !desk.authorWeek?{ideas:desk.ideas.length}:{})}
  return {presentation}
}
