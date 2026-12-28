import { randomUUID } from "node:crypto"
import type { JsonSchema } from "../../blueprints/social/brand-discovery/schemas"
import { privateNoteIssues } from "../../blueprints/social/weekly-planning/validation"
import { validateSchema } from "../../blueprints/social/brand-discovery/validation"
import { compileCreativeInput } from "../../blueprints/social/creative/context"
import { PURPOSES, type Assignment, type TeamWork } from "../../blueprints/social/creative/team"
import { POST_CHANNELS, validateChannelPlan } from "../../blueprints/social/weekly-planning/channel-plan"
import { CHANNEL_DECISION, DIRECTOR_DISCUSSION, DIRECTOR_IDEAS, EDITOR_BRIEF, EDITOR_CONFIRM, EDITOR_COORDINATE,
  type ChannelDecision, type EditorialWeek, type Placement } from "../../blueprints/social/weekly-planning/editorial"
import type { PlanningRun } from "../../blueprints/social/weekly-planning/model"
import { countPostChannels, type PostChannel, type PostFormat, type PostsPayload } from "../../blueprints/social/weekly-planning/posts"
import { isVideoFormat } from "../../blueprints/social/weekly-planning/production"
import { recentEditorialWork } from "../../blueprints/social/weekly-planning/sequence"
import type { BrandModelCall, BrandReasoner } from "../../infrastructure/models/brand-reasoning"
import { permittedPostChannels } from "./channel-plan"
import { creativeBackground } from "./creative"
import { CALENDAR_INSTRUCTIONS, planningDays } from "./idea-bank"

const obj = (properties: Record<string,JsonSchema>):JsonSchema => ({type:"object",properties,required:Object.keys(properties),additionalProperties:false})
const str = (maxLength=650,minLength=1) => ({type:"string",maxLength,minLength})
const optional = (maxLength=650) => ({type:["string","null"],maxLength,minLength:1})
const choice = (values:readonly string[]) => ({type:"string",enum:values})
const byChannel = (active:PostChannel[], schema:JsonSchema) => obj(Object.fromEntries(active.map(channel=>[channel,schema])))
const keyed = (ideas:EditorialWeek["ideas"]) => (ideas ?? []).map((idea,i)=>({ideaKey:"i"+(i+1),...idea}))
const current = (work:EditorialWeek) => Object.fromEntries(work.active.map(c=>[c,work.replies[c] ?? work.first[c]]))
const days = (run:PlanningRun) => planningDays(run.week).filter(d=>d.date>=run.payload.plannedOn)

export function editorialFormats(channel:PostChannel,paused:boolean,videoStory:boolean) {
  const standard:PostFormat[] = ["image","carousel"]
  if (channel!=="instagram") standard.push("text")
  if (channel!=="linkedin") standard.push("story")
  if (!paused) {
    standard.push("video")
    if (channel!=="linkedin") standard.push("reel")
    if (channel==="instagram" && videoStory) standard.push("video_story")
  }
  return standard
}

function selectedAudience(run:PlanningRun, channel?:PostChannel) {
  const p=run.payload, brief=p.socialStrategy?.payload.proposal?.weeklyBrief
  const focus = p.focus && [p.focus.primaryAudienceKey,...p.focus.secondaryAudienceKeys]
  const picked = p.basis.payload.landscape!.entries.filter(e=>e.influence!=="none")
    .flatMap((e,i)=>!focus || focus.includes("a"+(i+1)) ? [{name:e.audience.name,
      situation:e.source==="operator"?e.audience.buyingSituation:e.audience.description}] : [])
  return { assigned:brief?.byChannel.find(c=>c.channel===channel)?.audience ?? brief?.audience, picked }
}

function channelSchema(run:PlanningRun, work:EditorialWeek, channel:PostChannel) {
  const formats=editorialFormats(channel,work.videoPaused,!!run.payload.production?.instagramVideoStory)
  const ideas=keyed(work.ideas)
  return obj({role:str(),reason:str(),posts:{type:"array",minItems:0,items:obj({
    concept:str(1600,12),format:choice(formats),date:choice(days(run).map(d=>d.date)),
    directionKey:choice(run.payload.directions.map((_,i)=>"d"+(i+1))),purpose:choice(PURPOSES),
    reaction:str(280,4),signal:str(280,4),producer:choice(["none","photographer","illustrator","both","video"]),
    ideaKey:{type:["string","null"],enum:[...ideas.map(i=>i.ideaKey),null]},share:optional(360),
  })}})
}

export function validateChannelDecision(plan:ChannelDecision, count:number|null) {
  const errors:string[]=[]
  if (count!==null && plan.posts.length!==count) errors.push("Respect explicit placement count.")
  for (const p of plan.posts) {
    if (isVideoFormat(p.format)!==(p.producer==="video") || (p.format==="text")!==(p.producer==="none"))
      errors.push("Choose the production team matching the selected format.")
  }
  return errors
}

async function checked<T>(reason:BrandReasoner,call:BrandModelCall) {
  const validate=(value:unknown)=>{
    const errors=validateSchema(value,call.schema)
    return errors.length?errors:call.validate?.(value) ?? []
  }
  const result=await reason<T>({...call,validate})
  if (validate(result).length) throw Error("MODEL_CONTRACT: incomplete editorial checkpoint")
  return result
}

/** Convert the authors' decisions to the existing fact-check, correction and hold protocol.
 * No speculative text or unused idea grants publishing authority. */
function commission(run:PlanningRun,payload:PostsPayload,work:EditorialWeek) {
  const channels=POST_CHANNELS.map(channel=>{
    const row=work.replies[channel] ?? work.first[channel]
    const reason=row?.reason ?? "არხი ამ კვირაში გამორთულია."
    return {channel,count:row?.posts.length ?? 0,role:row?.role ?? "არხი შეჩერებულია.",reason,
      omissionReason:row?.posts.length ? null : reason}
  })
  const issues=validateChannelPlan({channels},{allowed:permittedPostChannels(run),requested:run.payload.cadence ?? null,retained:countPostChannels([])})
  if (issues.length) throw Error("MODEL_CONTRACT: inconsistent editorial decisions")
  payload.channelPlan={channels}
  const input=compileCreativeInput(run.payload.basis,work.active,{week:run.week},undefined,run.payload.production)
  const team:TeamWork={version:1,channelAuthors:true,id:randomUUID(),input,slots:[],records:{}}
  const assignments:Record<string,Assignment>={}
  const selected:Record<string,Placement>={}
  const used=new Set<string>()
  for (const channel of work.active) {
    for (const placement of (work.replies[channel] ?? work.first[channel])!.posts) {
      const key="c"+(team.slots.length+1)
      team.slots.push({channel,key})
      const {directionKey,purpose,reaction,signal,concept,ideaKey}=placement
      assignments[key]={subject:"brand",directionKey,purpose,reaction,signal}
      team.records["director:"+key]={concept,followUp:null}
      selected[key]=placement
      if (ideaKey) used.add(ideaKey)
    }
  }
  work.reserve=(work.ideas ?? []).filter((_,i)=>!used.has("i"+(i+1)))
  work.selections=selected
  if (team.slots.length) {
    team.records["brief:c1"]=assignments
    payload.team=team
  } else payload.creative=null
}

export type DeskRole = "editor" | "director" | "author"
/** Advance exactly one model call per lease. Persist first proposals before any
 * cross-channel dialogue. Reopening a failed stage never recreates its siblings. */
export async function advanceEditorial(run:PlanningRun,payload:PostsPayload,model:(role:DeskRole)=>BrandReasoner,
  readBank:()=>Promise<unknown[]>) {
  const p=run.payload, work=payload.editorial, active=work?.active ?? permittedPostChannels(run).filter(c=>!p.cadence || !!p.cadence[c])
  if (!active.length || !days(run).length) throw Error("No eligible editorial channel or date")
  const source=compileCreativeInput(p.basis,active,{week:run.week},undefined,p.production)
  const videoPaused=work?.videoPaused ?? p.production?.videoPaused===true
  const background={...creativeBackground(source),...(videoPaused?{motion:{brief:"ამ კვირაში ვიდეოს არ ვაკეთებთ."}}:{}),
    goal:p.objective?.objective,dates:days(run),directions:p.directions.map((d,i)=>({directionKey:"d"+(i+1),...d})),
    boundaries:p.socialStrategy?.payload.proposal?.plan.mustNotClaim ?? [],
    evidence:p.basis.payload.evidence.map(e=>({source:e.sourceKey,statement:e.statement})),
    visualRoles:["photographer","illustrator","both","video team"]}
  const common={...background,audience:selectedAudience(run)}
  const clientNotes=[p.priority,p.revisionNote].filter(Boolean)
  const requested=Object.fromEntries(active.map(c=>[c,p.cadence ? p.cadence[c] ?? 0 : null]))
  const editor={...common,active,requested,clientNotes,operatingRules:payload.operatingRules ?? p.operatingRules ?? []}
  const protect=(v:unknown)=>privateNoteIssues(v,clientNotes)
  if (!work) {
    const briefs=await checked<EditorialWeek["briefs"]>(model("editor"),{
      step:"weekly_editor_brief",version:"editor-brief-v1",prompt:EDITOR_BRIEF,
      input:{...editor,priorPlans:recentEditorialWork(p,run.week),results:p.evidence?.filter(e=>e.availability==="available") ?? []},
      schema:obj({creative:str(1200),channels:byChannel(active,str(1200))}),validate:protect})
    payload.editorial={active,videoPaused,briefs,first:{},replies:{}}
    return
  }
  if (!work.ideas) {
    const result=await checked<{ideas:NonNullable<EditorialWeek["ideas"]>}>(model("director"),{
      step:"creative_director",version:"director-pool-v1",prompt:DIRECTOR_IDEAS+"\n"+CALENDAR_INSTRUCTIONS,
      input:{...common,active,brief:work.briefs.creative,unusedIdeas:await readBank()},
      schema:obj({ideas:{type:"array",minItems:1,items:obj({title:str(180),concept:str(1400),condition:optional()})}})})
    work.ideas=result.ideas
    return
  }
  const first=active.find(c=>!work.first[c])
  const reply=work.assignment && active.find(c=>!work.replies[c] &&
    (work.opinion?.[c] || work.assignment?.[c]?.mandatory || work.assignment?.[c]?.suggestion))
  const channel=first ?? reply
  if (channel) {
    const ask=requested[channel] ?? null
    const choice=await checked<ChannelDecision>(model("author"),{
      step:"channel_"+channel+(first?"_first":"_reply"),version:"channel-author-v1",prompt:CHANNEL_DECISION+"\n"+CALENDAR_INSTRUCTIONS,
      input:{...background,channel,audience:selectedAudience(run,channel),brief:work.briefs.channels[channel],
        formats:editorialFormats(channel,videoPaused,!!p.production?.instagramVideoStory),requestedCount:ask,
        ideas:keyed(work.ideas),...(reply?{original:work.first[channel],peer:work.opinion?.[channel],editor:work.assignment?.[channel]}:{})},
      schema:channelSchema(run,work,channel),validate:v=>validateChannelDecision(v as ChannelDecision,ask)})
    if (first) work.first[channel]=choice
    else work.replies[channel]=choice
    return
  }
  if (!work.opinion) {
    work.opinion=await checked(model("director"),{
      step:"director_discussion",version:"peer-v1",prompt:DIRECTOR_DISCUSSION,
      input:{...common,brief:work.briefs.creative,ideas:keyed(work.ideas),firstPlans:work.first},
      schema:byChannel(active,optional(850))})
    return
  }
  if (!work.assignment) {
    work.assignment=await checked(model("editor"),{
      step:"weekly_editor_coordinate",version:"coordination-v1",prompt:EDITOR_COORDINATE,
      input:{...editor,briefs:work.briefs,firstPlans:work.first,priorPlans:recentEditorialWork(p,run.week)},
      schema:byChannel(active,obj({mandatory:optional(900),suggestion:optional(900)})),validate:protect})
    return
  }
  if (work.confirmation) throw Error("Editorial decisions already confirmed")
  work.confirmation=await checked(model("editor"),{
    step:"weekly_editor_confirm",version:"editor-confirm-v1",prompt:EDITOR_CONFIRM,
    input:{...editor,firstPlans:work.first,assignments:work.assignment,finalPlans:current(work)},
    schema:obj({result:str(650),comparison:str(650),unresolved:optional()}),validate:protect})
  commission(run,payload,work)
}

/** The channel author commissions the motion. A screenwriter and director
 * develop the scene before final caption writing. This makes no render call. */
export async function advanceScreenplay(run:PlanningRun,payload:PostsPayload,reason:BrandReasoner) {
  const desk=payload.editorial
  if (!desk || !payload.outline) return false
  const index=payload.outline.posts.findIndex((post,i)=>isVideoFormat(post.format) && !desk.scripts?.["p"+(i+1)] && !payload.copies["p"+(i+1)])
  if (index<0) return false
  const post=payload.outline.posts[index]!, key="p"+(index+1)
  const task=desk.selections?.[post.creativeDirectionKey ?? ""]
  const commissioned=await checked<NonNullable<EditorialWeek["scripts"]>[string]>(reason,{
    step:"video_script_"+key,version:"video-team-v1",
    prompt:`You are the screenwriter and director collaborating with this channel author. Choose a technique for the scene: approved footage, new shooting, generated video, motion graphics, editing or a combination. Preserve what the viewer should discover. Give a concrete shoot or production treatment, no invented files, promises or proof. Request genuine evidence for a real demonstration. A fictional scene may be generated when appropriate. Each Omni generation requires one to three approved reference images, does not require a predetermined visual style and is one 10-second portrait clip. If material is missing, name the prerequisite. Write only actual spoken words in script and exact overlays in onScreenText. Both may be empty. No caption. Honor the specified content language. Do not authorize production or publication.`,
    input:{contentLanguage:run.payload.basis.payload.input.language,channel:post.channels[0]?.channel,goal:run.payload.objective?.objective,
      brief:post.brief,format:post.format,commissionedVisual:post.visual,sharedSource:task?.share ?? null},
    schema:obj({script:str(1800,0),onScreenText:{type:"array",items:str(180),minItems:0,maxItems:6},treatment:str(800)})})
  desk.scripts ??= {}
  desk.scripts[key]=commissioned
  return true
}
