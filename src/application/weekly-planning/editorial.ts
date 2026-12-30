import { videoTeam, editInstructions, screenplaySchema, timelineIssues } from "../../blueprints/social/weekly-planning/video-team"
import { planningSummary } from "./desk-context"
import { randomUUID } from "node:crypto"
import type { JsonSchema } from "../../blueprints/social/brand-discovery/schemas"
import { privateNoteIssues } from "../../blueprints/social/weekly-planning/validation"
import { validateSchema } from "../../blueprints/social/brand-discovery/validation"
import { compileCreativeInput } from "../../blueprints/social/creative/context"
import { PURPOSES, type Assignment, type TeamWork } from "../../blueprints/social/creative/team"
import { POST_CHANNELS, validateChannelPlan } from "../../blueprints/social/weekly-planning/channel-plan"
import { CHANNEL_DECISION, DIRECTOR_DISCUSSION, DIRECTOR_IDEAS, EDITOR_BRIEF, EDITOR_CONFIRM, EDITOR_COORDINATE,
  type ChannelDecision, type EditorialIdea, type EditorialWeek, type Placement, type SourceOffer, type ByChannel, VISUAL_OPTIONS } from "../../blueprints/social/weekly-planning/editorial"
import type { PlanningRun } from "../../blueprints/social/weekly-planning/model"
import { countPostChannels, type PostChannel, type PostFormat, type PostsPayload } from "../../blueprints/social/weekly-planning/posts"
import { isVideoFormat } from "../../blueprints/social/weekly-planning/production"
import { applicablePostOperatingRules } from "../../blueprints/social/weekly-planning/post-context"
import { modelWeeks } from "../../blueprints/social/strategy/small-account"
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
// Only the author gets the personal aside. The common idea also stands alone
// when it is reviewed by a peer or reconsidered in a later week.
const ideaCore = ({title,concept,condition}:EditorialIdea):EditorialIdea => ({title,concept,condition})
const ideaKeyAt = (index:number) => "i"+(index+1)
const keyed = (ideas:EditorialWeek["ideas"], audience:"author"|"peer") =>
  (ideas ?? []).map((idea,i)=>({ideaKey:ideaKeyAt(i),...ideaCore(idea),
    ...(audience==="author" && idea.directorNote ? {directorNote:idea.directorNote} : {})}))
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

// Source keys refer only to first proposals in this brand's frozen batch.
// A suggestion is an invitation, independent of cross-posting or media rights.
function sourceCandidates(work:EditorialWeek) {
  return work.active.flatMap(channel=>(work.first[channel]?.posts ?? []).flatMap((p,i)=>p.format==="text"?[]:[
    {id:channel+"-"+(i+1),channel,format:p.format,concept:p.concept,ideaKey:p.ideaKey,producer:p.producer}
  ]))
}
type Candidate=ReturnType<typeof sourceCandidates>[number]
type Coordination=ByChannel<{mandatory:string|null;suggestion:null|{note:string|null;sources:{id:string;description:string}[]}}>

// An exact match is a cue for the author, never a veto. The editor also reads
// all the plans for less obvious similarities independent of these keys.
function samePageQuestion(posts:Placement[]) {
  const seen=new Map<string,string>()
  const dates=new Set<string>()
  const normalize=(s:string)=>s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim()
  for (const post of posts) {
    const keys=[post.ideaKey,normalize(post.concept),post.visualPreview && normalize(post.visualPreview)]
    for (const key of keys) {
      if (!key) continue
      const date=seen.get(key)
      if (date) { dates.add(date); dates.add(post.date) }
      else seen.set(key,post.date)
    }
  }
  if (!dates.size) return null
  return [...dates].sort().join(", ")+" — ამ გვერდზე ჩანაფიქრები ერთმანეთს ჰგავს. რას მიიღებს მაყურებელი განმეორებით ნახვისას? თუ გამეორება მიზანს ემსახურება, შეგიძლია გეგმა უცვლელად დატოვო."
}

function coordinate(work:EditorialWeek,decision:Coordination,sources:Candidate[]) {
  const offers:SourceOffer[]=[]
  const assignments:NonNullable<EditorialWeek["assignment"]>={}
  const byId=new Map(sources.map(s=>[s.id,s]))
  const sameIdea=(a:Candidate,b:Candidate)=>!!a.ideaKey && a.ideaKey===b.ideaKey && a.producer===b.producer
  function invite(source:Candidate,channel:PostChannel,description:string) {
    // Two reciprocal suggestions for the same material should not force
    // specialists to guess which of two invitations the other will choose.
    if (offers.some(o=>o.channels.includes(source.channel) && o.channels.includes(channel)
        && byId.get(o.id)?.channel===channel && sameIdea(source,byId.get(o.id)!))) return
    const motion=isVideoFormat(source.format)
    const offer=offers.find(item=>item.id===source.id)
    if (offer) {
      if (!offer.channels.includes(channel)) offer.channels.push(channel)
    } else offers.push({id:source.id,description,motion,channels:[source.channel,channel]})
  }
  for (const channel of work.active) {
    const {mandatory,suggestion}=decision[channel]!
    assignments[channel]={mandatory,suggestion:suggestion?.note ?? samePageQuestion(work.first[channel]?.posts ?? [])}
    for (const item of suggestion?.sources ?? []) invite(byId.get(item.id)!,channel,item.description)
  }
  // A common idea with matching production roles, or a Meta reel, merits
  // the option of one source even when the editor left no free-form note.
  for (const source of sources) {
    for (const other of work.active) {
      if (other===source.channel) continue
      const reel=source.format==="reel" && source.channel!=="linkedin" && other!=="linkedin"
      const same=(candidate:Candidate)=>sameIdea(source,candidate)
      if (!reel && !sources.some(c=>c.channel===other && same(c))) continue
      if (offers.some(o=>o.channels.includes(other) && o.channels.includes(source.channel) &&
        (o.id===source.id || same(byId.get(o.id)!)))) continue
      invite(source,other,source.concept)
    }
  }
  work.assignment=assignments
  work.sourceOffers=offers
}

function choices(work:EditorialWeek,channel:PostChannel) {
  return (work.sourceOffers ?? []).filter(s=>s.channels.includes(channel))
}

// Freeze each channel's choice before reconciling. A one-sided opt-in
// cannot reach a production brief or be counted as a shared source.
function agreedSources(work:EditorialWeek) {
  return (work.sourceOffers ?? []).flatMap(offer=>{
    const channels=offer.channels.filter(c=>work.replies[c]?.posts.some(p=>p.share===offer.id &&
      p.format!=="text" && isVideoFormat(p.format)===offer.motion))
    return new Set(channels).size>1 ? [{...offer,channels}] : []
  })
}
function completeReason(...values:(string|null)[]) {
  return values.some(s=>s && s.trim().length>=500 && !/[.!?…]["“”»)]?$/u.test(s.trim()))
    ? ["Finish the interrupted thought in complete sentences. Shorten the explanation while preserving the decision."] : []
}
function privateSourceKeys(value:unknown) {
  return /\b(?:facebook|instagram|linkedin)-\d+\b/i.test(JSON.stringify(value)) ?
    ["Use a plain-language description instead of internal source IDs in client-facing prose."] : []
}
const mediaPrompt=(paused:boolean)=>paused?"This week video is unavailable.":VISUAL_OPTIONS

function channelSchema(run:PlanningRun, work:EditorialWeek, channel:PostChannel, studio:boolean) {
  const formats=editorialFormats(channel,work.videoPaused,!!run.payload.production?.instagramVideoStory)
  const ideaKeys=(work.ideas ?? []).map((_,i)=>ideaKeyAt(i))
  const offered=choices(work,channel)
  return obj({role:str(),reason:str(2400),posts:{type:"array",minItems:0,items:obj({
    ...(studio?{visualPreview:optional(420)}:{}),concept:str(1600,12),format:choice(formats),date:choice(days(run).map(d=>d.date)),
    directionKey:choice(run.payload.directions.map((_,i)=>"d"+(i+1))),purpose:choice(PURPOSES),
    reaction:str(280,4),signal:str(280,4),producer:choice(["none","photographer","illustrator","both","video"]),
    ideaKey:{type:["string","null"],enum:[...ideaKeys,null]},share:offered.length?{type:["string","null"],enum:[...offered.map(o=>o.id),null]}:optional(120),
  })}})
}

export function validateChannelDecision(plan:ChannelDecision, count:number|null) {
  const errors=completeReason(plan.reason)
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
  const shared=agreedSources(work)
  for (const channel of work.active) {
    for (const placement of (work.replies[channel] ?? work.first[channel])!.posts) {
      const key="c"+(team.slots.length+1)
      team.slots.push({channel,key})
      const {directionKey,purpose,reaction,signal,concept,ideaKey}=placement
      assignments[key]={subject:"brand",directionKey,purpose,reaction,signal}
      team.records["director:"+key]={concept,followUp:null}
      const source=shared.find(s=>s.id===placement.share && s.channels.includes(channel) && s.motion===isVideoFormat(placement.format) && placement.format!=="text")
      selected[key]={...placement,share:source?.description ?? null,...(source?{sourceId:source.id}:{})}
      if (ideaKey) used.add(ideaKey)
    }
  }
  work.reserve=(work.ideas ?? []).filter((_,i)=>!used.has(ideaKeyAt(i))).map(ideaCore)
  work.selections=selected
  if (team.slots.length) {
    team.records["brief:c1"]=assignments
    payload.team=team
  } else payload.creative=null
}

export type DeskRole = "editor" | "director" | "author"
/** Advance at most one model call per lease. Persist first proposals before any
 * cross-channel dialogue. Reopening a failed stage never recreates its siblings. */
export async function advanceEditorial(run:PlanningRun,payload:PostsPayload,model:(role:DeskRole)=>BrandReasoner,
  readBank:()=>Promise<unknown[]>) {
  const p=run.payload, work=payload.editorial, active=work?.active ?? permittedPostChannels(run).filter(c=>!p.cadence || !!p.cadence[c])
  if (!active.length || !days(run).length) throw Error("No eligible editorial channel or date")
  const source=compileCreativeInput(p.basis,active,{week:run.week},undefined,p.production)
  const videoPaused=work?.videoPaused ?? p.production?.videoPaused===true
  const background={...planningSummary(creativeBackground(source)),...(videoPaused?{motion:{brief:"ამ კვირაში ვიდეოს არ ვაკეთებთ."}}:{}),
    goal:p.objective?.objective,dates:days(run),
    // A single compatibility key is already present in the output schema.
    ...(p.directions.length>1?{directions:p.directions.map((d,i)=>({directionKey:"d"+(i+1),...d}))}:{}),
    boundaries:p.socialStrategy?.payload.proposal?.plan.mustNotClaim ?? [],
    evidence:p.basis.payload.evidence.map(e=>({source:e.sourceKey,statement:e.statement})),
    visualRoles:["photographer","illustrator","both","video team"]}
  // The director and initial channel proposals see the observed catalogue.
  // Coordination and replies already have the proposals, including selected items.
  const { assortment: catalogue, ...desk } = background
  const summary={...desk,...(catalogue ? {observedCategories:catalogue.categories} : {})}
  const audiences={audience:selectedAudience(run),channelAudiences:Object.fromEntries(active.map(c=>[c,selectedAudience(run,c).assigned]))}
  const common={...summary,...audiences}
  const studio=!!payload.studioReview
  const creativeContext="\n"+mediaPrompt(videoPaused)+"\n"+CALENDAR_INSTRUCTIONS
  const clientNotes=[p.priority,p.revisionNote,...(p.editorInstructions??[])].filter(note=>note?.trim())
  const requested=Object.fromEntries(active.map(c=>[c,p.cadence ? p.cadence[c] ?? 0 : null]))
  const operatingRules=applicablePostOperatingRules((payload.operatingRules ?? p.operatingRules ?? []).filter(r=>r.status==="active"),
    active.map(channel=>({channel}))).map(({kind,effect,parameter,directive,scope})=>({kind,effect,parameter,directive,scope}))
  const editor={...common,active,requested,clientNotes,operatingRules}
  const protect=(v:unknown)=>privateNoteIssues(v,clientNotes)
  if (!work) {
    const priorPlans=recentEditorialWork(p,run.week)
    const results=modelWeeks(p.evidence ?? []).filter(e=>e.availability==="available" && e.week<run.week)
    // The goal and assigned audiences already arrive intact. With no findings or
    // obligations there is nothing for the editor to add before first proposals.
    const briefs=clientNotes.length || operatingRules.length || priorPlans.length || results.length
      ? await checked<EditorialWeek["briefs"]>(model("editor"),{
        step:"weekly_editor_brief",version:"editor-brief-v4",prompt:EDITOR_BRIEF+"\n"+CALENDAR_INSTRUCTIONS,
        input:{...editor,priorPlans,results},
        schema:obj({creative:str(1200,0),channels:byChannel(active,str(1200,0))}),validate:protect})
      : {creative:"",channels:{}}
    payload.editorial={active,videoPaused,briefs,first:{},replies:{}}
    return
  }
  if (!work.ideas) {
    const result=await checked<{ideas:NonNullable<EditorialWeek["ideas"]>}>(model("director"),{
      step:"creative_director",version:"director-pool-v5",prompt:DIRECTOR_IDEAS+creativeContext,
      input:{...background,...audiences,active,brief:work.briefs.creative || undefined,unusedIdeas:await readBank()},
      schema:obj({ideas:{type:"array",minItems:0,items:obj({
        title:str(180),concept:str(1400),condition:optional(),directorNote:optional(420),
      })}}),validate:protect})
    work.ideas=result.ideas
    return
  }
  const first=active.find(c=>!work.first[c])
  const reply=work.assignment && active.find(c=>!work.replies[c] &&
    (work.opinion?.[c] || work.assignment?.[c]?.mandatory || work.assignment?.[c]?.suggestion || choices(work,c).length))
  const channel=first ?? reply
  if (channel) {
    const ask=requested[channel] ?? null
    const offered=reply ? choices(work,channel) : []
    const choice=await checked<ChannelDecision>(model("author"),{
      step:"channel_"+channel+(first?"_first":"_reply"),version:"channel-author-v5",prompt:CHANNEL_DECISION+creativeContext+
        (studio?"\nIn visualPreview give the client one short complete Georgian sentence describing exactly what the audience will see. Omit production instructions, names of production roles and approval procedures. Use null only for a text-only post.":""),
      input:{...(first ? background : summary),channel,audience:selectedAudience(run,channel),brief:work.briefs.channels[channel] || undefined,
        formats:editorialFormats(channel,videoPaused,!!p.production?.instagramVideoStory),requestedCount:ask,
        ideas:keyed(work.ideas,"author"),...(reply?{offeredSources:offered,original:work.first[channel],peer:work.opinion?.[channel],editor:work.assignment?.[channel]}:{})},
      schema:channelSchema(run,work,channel,studio),validate:v=>{
        const plan=v as ChannelDecision
        const issues=[...validateChannelDecision(plan,ask),...protect(plan),...privateSourceKeys([plan.reason,...plan.posts.map(p=>p.visualPreview)])]
        for (const post of plan.posts) {
          if (post.share!==null && (post.format==="text" || !offered.some(s=>s.id===post.share && s.motion===isVideoFormat(post.format))))
            issues.push("Use null for independent production or the exact id of a compatible offeredSource. Only a video may use motion sources.")
          if (studio && ((post.format==="text")!==!post.visualPreview ||
              post.visualPreview && post.visualPreview.length>=400 && !/[.!?…]["“”»)]?$/u.test(post.visualPreview.trim())))
            issues.push("For visual posts, give one complete Georgian sentence in visualPreview. For text posts use null.")
        }
        return issues
      }})
    if (first) work.first[channel]=choice
    else work.replies[channel]=choice
    return
  }
  if (!work.opinion) {
    work.opinion=await checked(model("director"),{
      step:"director_discussion",version:"peer-v5",prompt:DIRECTOR_DISCUSSION+creativeContext,
      input:{...common,brief:work.briefs.creative || undefined,ideas:keyed(work.ideas,"peer"),firstPlans:work.first},
      schema:byChannel(active,optional(850)),validate:protect})
    return
  }
  if (!work.assignment) {
    const availableSources=sourceCandidates(work)
    const sourceIds=availableSources.map(s=>s.id)
    const suggestion={...obj({note:optional(900),sources:{type:"array",minItems:0,items:obj({
      id:sourceIds.length ? choice(sourceIds) : str(80),description:str(520),
    })}}),type:["object","null"]}
    const decision=await checked<Coordination>(model("editor"),{
      step:"weekly_editor_coordinate",version:"coordination-v4",prompt:EDITOR_COORDINATE+"\n"+CALENDAR_INSTRUCTIONS,
      input:{...editor,briefs:work.briefs,firstPlans:work.first,availableSources,priorPlans:recentEditorialWork(p,run.week)},
      schema:obj(Object.fromEntries(active.map(channel=>{
        const binding=clientNotes.length || applicablePostOperatingRules(operatingRules,[{channel}]).some(r=>r.effect!=="allow")
        return [channel,obj({mandatory:binding ? optional(900) : {type:"null",enum:[null]},suggestion})]
      }))),validate:v=>{
        const issues=protect(v)
        for (const channel of active) for (const source of (v as Coordination)[channel]?.suggestion?.sources ?? []) {
          if (!availableSources.some(c=>c.id===source.id && c.channel!==channel))
            issues.push("Offer an available source to a DIFFERENT channel by its exact id. Use an empty sources list for a note only.")
        }
        return issues
      }})
    coordinate(work,decision,availableSources)
    return
  }
  if (work.confirmation) throw Error("Editorial decisions already confirmed")
  const shared=agreedSources(work)
  work.confirmation=await checked(model("editor"),{
    step:"weekly_editor_confirm",version:"editor-confirm-v4",prompt:EDITOR_CONFIRM+"\n"+CALENDAR_INSTRUCTIONS,
    input:{...editor,firstPlans:work.first,assignments:work.assignment,finalPlans:current(work),
      productionCoordination:{proposed:work.sourceOffers?.length ?? 0,agreed:shared.length,shared}},
    schema:obj({...(studio?{lead:str(700)}:{}),result:str(1900),comparison:str(1900),unresolved:optional(1600)}),
    validate:v=>{
      const {lead,result,comparison,unresolved}=v as NonNullable<EditorialWeek["confirmation"]>
      return [...protect(v),...privateSourceKeys(v),...completeReason(lead ?? null,result,comparison,unresolved)]
    }})
  commission(run,payload,work)
}

/** The channel author commissions the motion. The screenwriter, director and film editor
 * develop the scene before final caption writing. This makes no render call. */
export async function advanceScreenplay(run:PlanningRun,payload:PostsPayload,reason:BrandReasoner) {
  const desk=payload.editorial
  if (!desk || !payload.outline) return false
  const index=payload.outline.posts.findIndex((post,i)=>isVideoFormat(post.format) && !desk.scripts?.["p"+(i+1)] && !payload.copies["p"+(i+1)])
  if (index<0) return false
  const post=payload.outline.posts[index]!, key="p"+(index+1)
  const task=desk.selections?.[post.creativeDirectionKey ?? ""]
  // Only mutually agreed material is shared. Parallel channel briefs stay private.
  const related=task?.sourceId && task.share ? payload.outline.posts.flatMap((other,i)=>{
    const choice=desk.selections?.[other.creativeDirectionKey ?? ""]
    const cut=desk.scripts?.["p"+(i+1)]
    return cut && choice && choice.sourceId===task.sourceId && choice.share===task.share ? [cut] : []
  }) : []
  const brand=run.payload.basis.payload.understanding
  const commissioned=await checked<NonNullable<EditorialWeek["scripts"]>[string]>(reason,{
    step:"video_script_"+key,version:"video-team-v3",
    prompt:[videoTeam,editInstructions,
      "Return the finished script and exact overlays, both optional in content. No caption. In treatment give the concrete visual interpretation, including what makes the opening and ending work. Honor contentLanguage. If a shared cut already works, you may return that cut unchanged."].join("\n"),
    input:{aiVideoAvailable:run.payload.production?.aiVideo===true,contentLanguage:run.payload.basis.payload.input.language,
      brand:{name:brand?.name,positioning:brand?.positioning,voice:brand?.voice},channel:post.channels[0]?.channel,
      goal:run.payload.objective?.objective,channelIntent:post.why,brief:post.brief,format:post.format,
      commissionedVisual:post.visual,sharedSource:task?.share ?? null,...(related.length?{existingCuts:related}:{})},
    schema:screenplaySchema,
    validate:value=>timelineIssues(value as NonNullable<EditorialWeek["scripts"]>[string])})
  desk.scripts ??= {}
  desk.scripts[key]=commissioned
  return true
}
