import { advanceAuthorWeek, originalFields, originalIssues, originalInstructions, titleIssues } from "./author-week"
import { regularFeedPilot, regularFeedBrief, regularFeedPrinciples, regularFeedReview } from "../../blueprints/social/regular-feed"
import { draftingRecall } from "../../blueprints/social/shared-reference"
import { videoTeam, editInstructions, screenplayForFrames, referenceInstructions, timelineIssues } from "../../blueprints/social/weekly-planning/video-team"
import { reviewSummary } from "../team/shared-assistant"
import { compileBrandKnowledge } from "../../blueprints/social/brand-discovery/knowledge"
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
    assignments[channel]={mandatory,suggestion:suggestion?.note ?? null}
    for (const item of suggestion?.sources ?? []) invite(byId.get(item.id)!,channel,item.description)
  }
  // Similarity is evidence for the editor, not an automatic second commission.
  // Only a colleague's actual invitation can open a shared production choice.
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
// The editor already interprets private owner instructions. Only a scoped, explicit
// commission can introduce a sales placement. Neither a business target nor
// a permission to mention prices grants such a commission.
const feedContext = regularFeedPilot ? "\n" + regularFeedPrinciples : ""
const creativeFeed = regularFeedPilot ? regularFeedBrief +
  "\nRead recentWork as previous intentions, not proof of publication. Look for a fresh observation within this page’s recognisable point of view.\n" : ""
const assessFeed = regularFeedPilot ? "\n" + regularFeedReview : ""
const salesScope = `
Set orderedSales to true only for the channel(s) where clientNotes explicitly commission a sales post this week. Leave it false for business objectives, catalogue details, permissions, past offers, examples, or a request for separate advertising. Describe the specific task and its limits in the corresponding private channel brief, keeping every other placement editorial. This never authorizes publication or spending.`
const mediaPrompt=(paused:boolean)=>paused?"This week video is unavailable.":VISUAL_OPTIONS

function channelSchema(run:PlanningRun, work:EditorialWeek, channel:PostChannel, studio:boolean) {
  const formats=editorialFormats(channel,work.videoPaused,!!run.payload.production?.instagramVideoStory)
  const ideaKeys=(work.ideas ?? []).map((_,i)=>ideaKeyAt(i))
  const offered=choices(work,channel)
  const stored=work.authorWeek?.pages[channel]
  const revision=!!work.assignment
  return obj({role:str(),reason:str(2400),posts:{type:"array",minItems:0,
    ...(stored && !revision ? {minItems:stored.length,maxItems:stored.length} : {}),items:obj({
    ...(stored && revision ? {original:obj(originalFields(channel))} : {}),
    ...(studio?{visualPreview:optional(420)}:{}),concept:str(1600,12),format:choice(formats),date:choice(days(run).map(d=>d.date)),
    directionKey:choice(run.payload.directions.map((_,i)=>"d"+(i+1))),purpose:choice(regularFeedPilot && !work.briefs.orderedSales?.[channel] ? PURPOSES.filter(p=>p!=="sale") : PURPOSES),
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
  readBank:()=>Promise<unknown[]>, authorMode?:{start:boolean;readPrevious:()=>Promise<unknown[]>}) {
  const p=run.payload, work=payload.editorial, active=work?.active ?? permittedPostChannels(run).filter(c=>!p.cadence || !!p.cadence[c])
  if (!active.length || !days(run).length) throw Error("No eligible editorial channel or date")
  const source=compileCreativeInput(p.basis,active,{week:run.week},undefined,p.production)
  const videoPaused=work?.videoPaused ?? p.production?.videoPaused===true
  const priorPlans=recentEditorialWork(p,run.week)
  const history=regularFeedPilot && priorPlans.length ? {recentWork:priorPlans.map(({week,title,job,takeaway})=>({week,title,job,takeaway}))} : {}
  const background={...planningSummary(creativeBackground(source)),...(videoPaused?{motion:{brief:"ამ კვირაში ვიდეოს არ ვაკეთებთ."}}:{}),
    ...draftingRecall(run),brandKnowledge:compileBrandKnowledge(p.basis.payload),siteReview:reviewSummary(p.basis.payload,p.sourceRefresh),
    goal:p.objective?.objective,dates:days(run),
    // A single compatibility key is already present in the output schema.
    ...(p.directions.length>1?{directions:p.directions.map((d,i)=>({directionKey:"d"+(i+1),...d}))}:{}),
    boundaries:p.socialStrategy?.payload.proposal?.plan.mustNotClaim ?? [],
    evidence:p.basis.payload.evidence.map(e=>({source:e.sourceKey,statement:e.statement})),
    visualRoles:["photographer","illustrator","both","video team"]}
  // Early proposals get the catalog guide. Specific items are available on demand.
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
  const results=modelWeeks(p.evidence ?? []).filter(e=>e.availability==="available" && e.week<run.week)
  if (!work) {
    const hasRequests=regularFeedPilot && clientNotes.length>0
    // The goal and assigned audiences already arrive intact. With no findings or
    // obligations there is nothing for the editor to add before first proposals.
    const briefs=clientNotes.length || operatingRules.length || priorPlans.length || results.length
      ? await checked<EditorialWeek["briefs"]>(model("editor"),{
        step:"weekly_editor_brief",version:"editor-brief-v5",prompt:EDITOR_BRIEF+feedContext+(hasRequests?salesScope:"")+"\n"+CALENDAR_INSTRUCTIONS,
        input:{...editor,priorPlans,results},
        schema:obj({creative:str(1200,0),channels:byChannel(active,str(1200,0)),
          ...(hasRequests ? {orderedSales:byChannel(active,{type:"boolean"})} : {})}),validate:protect})
      : {creative:"",channels:{}}
    // Freeze protocol selection with the first checkpoint. A resumed batch
    // cannot switch authors if the deployment setting changes mid-week.
    const start=regularFeedPilot && authorMode?.start && !active.some(c=>briefs.orderedSales?.[c])
    payload.editorial={active,videoPaused,briefs,first:{},replies:{},
      ...(start ? {ideas:[],authorWeek:{version:1,previous:await authorMode.readPrevious(),reflections:{},sketches:{},pages:{}}} : {})}
    return
  }
  if (work.authorWeek) {
    const research=Object.fromEntries(Object.entries(summary).filter(([key])=>
      !["goal","directions","visualRoles"].includes(key)))
    if(await advanceAuthorWeek({work,model,research,audiences,results,protect:v=>[...protect(v),...privateSourceKeys(v)],
      dates:days(run).map(d=>d.date),language:p.basis.payload.input.language,
      count:c=>requested[c] ?? null,formats:c=>editorialFormats(c,work.videoPaused,!!p.production?.instagramVideoStory),
      archive:priorPlans.filter(row=>Date.parse(row.week)<Date.parse(run.week)-7*86400000)
        .map(({week,title,job})=>({week,title,job})),
    }))return
  }
  if (!work.ideas) {
    const result=await checked<{ideas:NonNullable<EditorialWeek["ideas"]>}>(model("director"),{
      step:"creative_director",version:"director-pool-v6",prompt:creativeFeed+DIRECTOR_IDEAS+creativeContext,
      input:{...background,...history,...audiences,active,brief:work.briefs.creative || undefined,unusedIdeas:await readBank()},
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
    // Advisory replies can retain the frozen proposal with a single null. The
    // strict API requires an object at the root. Never waive an actual mandate.
    const canKeep=!!reply && !work.assignment?.[channel]?.mandatory
    const planSchema=channelSchema(run,work,channel,studio)
    const page=work.authorWeek?.pages[channel]
    const authored=!!page
    const protocol=first
      ? "The author has completed this page. Describe each existing story for production in the exact supplied order, format and date. Give its real intent and audience signal AFTER reading it. The system attaches the original unchanged. Do not pitch alternatives, choose a new topic or revise it. Null ideaKey and share. Use the appropriate producer and existing direction reference."
      : "The original page is complete. Revise only where necessary. Preserve unaffected posts including their exact originals. Keep private advice out of the public work. Use the exact offered id for a shared source only with your consent. Null ideaKey. "+originalInstructions
    const choice=await checked<ChannelDecision|{revision:ChannelDecision|null}>(model("author"),{
      step:authored ? "author_week_"+channel+(first?"_describe":"_revision") : "channel_"+channel+(first?"_first":"_reply"),
      version:authored ? "author-week-v1" : "channel-author-v6",prompt:(authored ? protocol+"\n"+mediaPrompt(videoPaused)+"\nFor an imagined still or carousel that the studio can draw, choose illustrator. Preserve actual evidentiary requirements.\n"+CALENDAR_INSTRUCTIONS : creativeFeed+CHANNEL_DECISION+assessFeed+creativeContext)+
        (regularFeedPilot && work.briefs.orderedSales?.[channel] ? "\nOnly the explicit sales assignment in your private brief may use purpose=sale. Respect its scope. It has no effect on the other posts." : "")+
        (canKeep?"\nYour first plan stands. Return {revision:null} to leave it exactly as it is, without explanation. For a change or an opt-in to a shared source, place the full revised decision in revision.":"")+
        (studio?"\nIn visualPreview give the client one short complete Georgian sentence describing exactly what the audience will see. Omit production instructions, names of production roles and approval procedures. Use null only for a text-only post.":""),
      input:{...(authored ? {contentLanguage:p.basis.payload.input.language,strategies:work.authorWeek!.strategies,
          dates:days(run),directions:p.directions.length===1 ? ["d1"] : p.directions.map((d,i)=>({key:"d"+(i+1),...d})),...(first?{page}:{brand:summary.brandKnowledge})}
        : {...(first ? background : summary),...history}),channel,audience:selectedAudience(run,channel),brief:work.briefs.channels[channel] || undefined,
        formats:editorialFormats(channel,videoPaused,!!p.production?.instagramVideoStory),requestedCount:ask,
        ideas:keyed(work.ideas,"author"),...(reply?{offeredSources:offered,original:work.first[channel],peer:work.opinion?.[channel],editor:work.assignment?.[channel]}:{})},
      schema:canKeep ? obj({revision:{...planSchema,type:["object","null"]}}) : planSchema,validate:v=>{
        const plan=canKeep ? (v as {revision:ChannelDecision|null}).revision : v as ChannelDecision
        if (plan===null) return []
        const issues=[...validateChannelDecision(plan,ask),...protect(plan),...privateSourceKeys([plan.reason,...plan.posts.map(p=>p.visualPreview)])]
        if(authored && reply) issues.push(...titleIssues(plan.posts.map(post=>post.original!.title)))
        for (const [index,post] of plan.posts.entries()) {
          if(authored && first && (page[index]?.date!==post.date || page[index]?.format!==post.format))
            issues.push("Keep every submitted date and format in the author's order.")
          if(post.original)issues.push(...originalIssues(post.original,post.format),...privateSourceKeys(post.original))
          if (post.share!==null && (post.format==="text" || !offered.some(s=>s.id===post.share && s.motion===isVideoFormat(post.format))))
            issues.push("Use null for independent production or the exact id of a compatible offeredSource. Only a video may use motion sources.")
          if (studio && ((post.format==="text")!==!post.visualPreview ||
              post.visualPreview && post.visualPreview.length>=400 && !/[.!?…]["“”»)]?$/u.test(post.visualPreview.trim())))
            issues.push("For visual posts, give one complete Georgian sentence in visualPreview. For text posts use null.")
        }
        return issues
      }})
    const decision="revision" in choice ? choice.revision ?? work.first[channel]! : choice
    if (first && page) decision.posts.forEach((post,i)=>{
      const {title,caption,frames,sound,slides,needs}=page[i]!
      post.original={title,caption,frames,sound,slides,needs}
    })
    if (first) work.first[channel]=decision
    else work.replies[channel]=decision
    return
  }
  if (!work.opinion) {
    if(work.authorWeek) {
      // Visible pages only. No author rationale, production notes or strategy.
      const pages=Object.fromEntries(active.map(c=>[c,work.authorWeek!.pages[c]!.map(
        ({date,format,caption,frames,sound,slides})=>({date,format,caption,frames,sound,slides}))]))
      work.opinion=await checked(model("director"),{
        step:"author_week_read",version:"author-week-v1",
        prompt:regularFeedReview+"\nწაიკითხეთ თითოეული ფიდი, როგორც მკითხველმა. მიუთითეთ კონკრეტული მომენტი, სადაც იკარგება ინტერესი, მეორდება ხერხი ან კადრები ერთმანეთს ეწინააღმდეგება. შენიშვნა არჩევითია. თუ სათქმელი არ გაქვთ, დააბრუნეთ null. ნუ გადაწერთ ამბავს და ნუ მიანიჭებთ ქულებს.",
        input:{pages},schema:byChannel(active,optional(850)),validate:protect})
      return
    }
    work.opinion=await checked(model("director"),{
      step:"director_discussion",version:"peer-v6",prompt:creativeFeed+DIRECTOR_DISCUSSION+assessFeed+creativeContext,
      input:{...common,...history,brief:work.briefs.creative || undefined,ideas:keyed(work.ideas,"peer"),firstPlans:work.first},
      schema:byChannel(active,optional(850)),validate:protect})
    return
  }
  if (!work.assignment) {
    // One page with at most one placement has no coordination decision to
    // make unless there is history or an actual obligation to reconcile.
    const only=active.length===1 ? active[0] : undefined
    if (only && (work.first[only]?.posts.length ?? 0)<2 && !priorPlans.length &&
        !clientNotes.length && !operatingRules.length) {
      work.assignment={[only]:{mandatory:null,suggestion:null}}
      work.sourceOffers=[]
      return
    }
    const availableSources=sourceCandidates(work)
    const sourceIds=availableSources.map(s=>s.id)
    const suggestion={...obj({note:optional(900),sources:{type:"array",minItems:0,items:obj({
      id:sourceIds.length ? choice(sourceIds) : str(80),description:str(520),
    })}}),type:["object","null"]}
    const decision=await checked<Coordination>(model("editor"),{
      step:"weekly_editor_coordinate",version:"coordination-v5",prompt:EDITOR_COORDINATE+feedContext+"\n"+CALENDAR_INSTRUCTIONS,
      input:{...editor,briefs:work.briefs,firstPlans:work.first,availableSources,priorPlans},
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
  // Match commission() ordering, not the later chronological order.
  const slots=active.flatMap(channel=>(work.replies[channel] ?? work.first[channel])!.posts.map(
    (_,index)=>({channel,position:index+1}))).map((row,i)=>({...row,key:"c"+(i+1)}))
  const impact={...obj({scope:choice(["additional","placements","week"]),placements:{
    type:"array",minItems:0,maxItems:slots.length,items:slots.length?choice(slots.map(s=>s.key)):str(20)}}),type:["object","null"]}
  const routing=studio ? `
A request is binding only when it actually comes from the owner or an applicable current rule. Never treat an example, a previous edition, an outcome, channel similarity or a colleague's suggestion as an obligation.
Return impact=null, unresolved=null and affectedChannels=[] if nothing is outstanding. Otherwise state the remaining work in natural Georgian, without internal keys. Distinguish an omitted extra deliverable from defects in work already written:
- additional: only an extra piece or coordination task is missing. Even if requested for multiple networks, no existing placement violates a requirement. Keep placements empty. Describe the missing work as an editorial task, without asking the owner to create it or holding other drafts.
- placements: existing pieces violate a concrete instruction. List only their exact keys from placementIndex (one-based position in each finalPlans channel). Match affectedChannels exactly. Never hold a whole network because one item is missing or another is faulty.
- week: only an explicit prerequisite that prevents the whole edition from proceeding. Both arrays empty. Never use this for an unmet count, a missing extra idea or a missing channel version alone.
For mixed cases preserve real restrictions. Do not classify actual violations, rights, safety, factual, approval or operating restrictions as additional.` : ""
  work.confirmation=await checked(model("editor"),{
    step:"weekly_editor_confirm",version:studio?"editor-confirm-v6":"editor-confirm-v5",prompt:EDITOR_CONFIRM+feedContext+assessFeed+"\n"+CALENDAR_INSTRUCTIONS+routing,
    input:{...editor,...history,firstPlans:work.first,assignments:work.assignment,finalPlans:current(work),...(studio?{placementIndex:slots}:{}),
      productionCoordination:{proposed:work.sourceOffers?.length ?? 0,agreed:shared.length,shared}},
    schema:obj({...(studio?{lead:str(700),impact,affectedChannels:{type:"array",items:choice(active),minItems:0,maxItems:active.length}}:{}),result:str(1900),comparison:str(1900),unresolved:optional(1600)}),
    validate:v=>{
      const {lead,result,comparison,unresolved,affectedChannels,impact:effect}=v as NonNullable<EditorialWeek["confirmation"]>
      if (affectedChannels && ((!unresolved && affectedChannels.length) || new Set(affectedChannels).size!==affectedChannels.length))
        return ["List only the distinct channels affected by a pending obligation."]
      if(studio && !!unresolved!==!!effect)return ["Set impact only for an actual pending obligation."]
      if(effect){
        const ids=effect.placements
        if(effect.scope==="placements"){
          const targets=new Set(slots.filter(slot=>ids.includes(slot.key)).map(slot=>slot.channel))
          if(!ids.length || ids.length!==new Set(ids).size || targets.size!==affectedChannels?.length ||
            affectedChannels.some(c=>!targets.has(c)))return ["List exact affected placements once and only their channels."]
        }else if(ids.length || effect.scope==="week" && affectedChannels?.length)
          return ["Use no placement keys for a missing addition or a week-wide rule. Leave week-wide channels empty."]
      }
      if (unresolved && !clientNotes.length && !operatingRules.some(r=>r.effect!=="allow") &&
          !work.active.some(ch=>work.assignment?.[ch]?.mandatory))
        return ["No owner or operating obligation is pending. Leave unresolved null."]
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
    step:"video_script_"+key,version:"video-team-v4",
    prompt:[videoTeam+feedContext,editInstructions,referenceInstructions(post.visual.frames.length),
      ...(task?.original?["Use the complete authorOriginal as the source of truth for the scene order, dialogue, exact reveals, sound and silence. Copy its intent into the executable timeline without introducing new copy, promotional beats or exposing internal notes. The shorter visual slots are references only."]:[]),
      "Return the finished script and exact overlays, both optional in content. No caption. In treatment give the concrete visual interpretation, including what makes the opening and ending work. Honor contentLanguage. If a shared cut already works, you may return that cut unchanged."].join("\n"),
    input:{aiVideoAvailable:run.payload.production?.aiVideo===true,contentLanguage:run.payload.basis.payload.input.language,
      brand:{name:brand?.name,positioning:brand?.positioning,voice:brand?.voice},channel:post.channels[0]?.channel,
      goal:run.payload.objective?.objective,assignedAudience:selectedAudience(run,post.channels[0]?.channel).assigned,channelIntent:post.why,brief:post.brief,format:post.format,
      ...(task?.original?{authorOriginal:task.original}:{}),commissionedVisual:post.visual,sharedSource:task?.share ?? null,...(related.length?{existingCuts:related}:{})},
    schema:screenplayForFrames(post.visual.frames.length),
    validate:value=>timelineIssues(value as NonNullable<EditorialWeek["scripts"]>[string],post.visual.frames.length)})
  desk.scripts ??= {}
  desk.scripts[key]=commissioned
  return true
}


// A missing placement or a week-wide requirement cannot be attributed to
// an unrelated draft. Keep a global approval hold when no narrower scope exists.
export function holdUnmetObligation(payload:PostsPayload) {
  const {review,outline,editorial}=payload
  const pending=editorial?.confirmation
  if (!pending?.unresolved || !review || !outline) return
  const channels=pending.affectedChannels ?? []
  const scoped=channels.length && channels.every(channel=>editorial!.active.includes(channel) &&
    outline.posts.some(post=>post.channels.some(item=>item.channel===channel)))
  let keys:string[]
  const scope=pending.impact
  if(scope){
    // A missing deliverable has no existing copy to repair. Keep its note in
    // the studio. Independent review, consent and safety checks stay intact.
    if(scope.scope==="additional" && !scope.placements.length)return
    keys=["week"]
    if(scope.scope==="placements" && scoped && scope.placements.length){
      const wanted=new Set(scope.placements)
      const found=new Set<string>()
      const matched:string[]=[]
      const covered=new Set<PostChannel>()
      for(const [i,post] of outline.posts.entries()){
        const key=post.creativeDirectionKey
        if(!key || !wanted.has(key))continue
        found.add(key)
        matched.push("p"+(i+1))
        for(const c of post.channels)covered.add(c.channel)
      }
      if(wanted.size===scope.placements.length && found.size===wanted.size && matched.length===wanted.size &&
        covered.size===channels.length && channels.every(c=>covered.has(c)))keys=matched
    }
  }else{
    // Legacy confirmations cannot identify an individual selection.
    keys=scoped ? outline.posts.flatMap((post,index)=>
      post.channels.some(c=>channels.includes(c.channel))?["p"+(index+1)]:[]) : ["week"]
  }
  for (const postKey of keys) if (!review.issues.some(i=>i.postKey===postKey && i.severity==="blocking" && i.message===pending.unresolved))
    review.issues.push({postKey,severity:"blocking",message:pending.unresolved})
}
