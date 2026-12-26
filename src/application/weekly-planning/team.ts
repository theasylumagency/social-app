import { randomUUID } from "node:crypto"
import type { JsonSchema } from "../../blueprints/social/brand-discovery/schemas"
import { normalizeExcerpt, validateSchema } from "../../blueprints/social/brand-discovery/validation"
import { creativeSituations, type CreativeInput, type CreativeDirection } from "../../blueprints/social/creative/model"
import { PURPOSES, creativeJob, detailPrompts, directorPrompt, boldDirection, curiosityDirection, type DirectorStyle, firstPass, lastPass, strategistPrompt,
  type Assignment, type Commission, type DetailSet, type DetailRole, type Take, type TeamStage,
  type TeamTask, type TeamWork } from "../../blueprints/social/creative/team"
import type { PlanningRun } from "../../blueprints/social/weekly-planning/model"
import { countPostChannels, type PostsPayload } from "../../blueprints/social/weekly-planning/posts"
import type { BrandModelCall, BrandReasoner } from "../../infrastructure/models/brand-reasoning"
import type { BankIdea } from "../../blueprints/social/ideas"
import { creativeBackground } from "./creative"
import { checkConcept } from "./team-check"

const text = (maxLength: number, minLength=1) => ({type:"string", minLength, maxLength})
const one = (values: readonly string[]) => ({type:"string",enum:values})
const object = (properties: Record<string, JsonSchema>) =>
  ({type:"object", additionalProperties:false, properties, required:Object.keys(properties)})
export type TeamContext = Pick<PlanningRun,"brandId"|"week"> & Pick<PlanningRun["payload"],"directions"|"objective"|"operatingRules">
type RecordValue = TeamWork["records"][string]
export const taskId = ({stage,key}: TeamTask) => stage + ":" + key
const get = <T extends RecordValue>(w: TeamWork, stage:TeamStage, key:string) => w.records[taskId({stage,key})] as T | undefined

/** A new cadence allocates only missing jobs. Prior notes remain private and cannot be overwritten. */
export function startTeam(input: CreativeInput, payload: PostsPayload, style: DirectorStyle = "original"): TeamWork {
  if (!payload.channelPlan || payload.f1 || payload.situationWork || (payload.creative && payload.creative.mode !== "directed"))
    throw Error("Incompatible team protocol")
  const kept = countPostChannels(payload.outline?.posts ?? [])
  const records = payload.team?.records ?? {}
  let n = Math.max(0, ...Object.keys(records).map(id=>Number(id.split(":c")[1]) || 0),
    ...(payload.creative?.directions ?? []).map(d=>Number(d.key.slice(1)) || 0))
  const slots = payload.channelPlan.channels.flatMap(({channel,count}) =>
    Array.from({length: count - (kept[channel] ?? 0)}, () => ({key:"c"+(++n),channel})))
  if (!slots.length || slots.length > 15) throw Error("Missing or excessive commissions")
  // Keep the earlier voice on a resumed or expanded week, including pre-style snapshots.
  const directorStyle = payload.team ? (payload.team.directorStyle ?? "original") : style
  return {version:1, directorStyle, id:payload.creative?.id ?? randomUUID(), input, records, slots,
    ...(payload.team?.previousRepairs ? { previousRepairs: payload.team.previousRepairs } : {}) }
}

const sheet = (work:TeamWork) => get<Record<string,Assignment>>(work, "brief", work.slots[0]!.key)
const finalTake = (work:TeamWork,key:string) => get<Take>(work,"repair",key) ?? get<Take>(work,"finish",key) ?? get<Take>(work,"director",key)
const accepted = (work:TeamWork,key:string) => get<BankIdea>(work,"recheck",key) ?? get<BankIdea>(work,"check",key)
const blocked = (check:BankIdea) => check.verdict.state === "blocked" || check.verdict.state === "in_review"

export function pendingTeamTasks(work:TeamWork): TeamTask[] {
  if (!sheet(work)) return [{stage:"brief",key:work.slots[0]!.key}]
  const tasks: TeamTask[] = []
  for (const {key} of work.slots) {
    const missing = (["observer","associator"] as const).filter(role=>!get(work,role,key))
    const draft = get<Take>(work,"director",key)
    const check = get<BankIdea>(work,"check",key)
    if (missing.length) tasks.push(...missing.map(stage=>({stage,key})))
    else if (!draft) tasks.push({stage:"director",key})
    else if (draft.followUp && !get(work,"more",key)) tasks.push({stage:"more",key})
    else if (draft.followUp && !get(work,"finish",key)) tasks.push({stage:"finish",key})
    else if (!check) tasks.push({stage:"check",key})
    else if (blocked(check) && !get(work,"repair",key)) tasks.push({stage:"repair",key})
    else if (blocked(check) && !get(work,"recheck",key)) tasks.push({stage:"recheck",key})
  }
  return tasks
}

function assignment(work:TeamWork,key:string) {
  const row = sheet(work)?.[key]
  const slot = work.slots.find(s=>s.key===key)
  if (!row || !slot) throw Error("Missing team brief")
  const {subject,...rest} = row
  const commission:Commission = {...rest,channel:slot.channel}
  const index = subject === "brand" ? undefined : Number(subject.slice(1))-1
  const situation = index === undefined ? {business:work.input.business} : creativeSituations(work.input)[index]
  if (!situation) throw Error("Missing situation")
  return {index,commission,situation}
}

async function checked<T>(reason:BrandReasoner,call:BrandModelCall) {
  const validate = (v:unknown) => {
    const issues = validateSchema(v,call.schema)
    return issues.length ? issues : call.validate?.(v) ?? []
  }
  const value = await reason<T>({...call,validate})
  if (validate(value).length) throw Error("MODEL_CONTRACT: invalid creative team response")
  return value
}

export function detailCall(input:CreativeInput,situation:unknown,role:DetailRole,followUp?:{own:DetailSet;question:string}): BrandModelCall {
  return {step:"creative_exploration",version:"team-"+role+(followUp?"-more":"")+"-v1",
    prompt:detailPrompts[role]+(followUp?" განავითარე კონკრეტული დეტალი დირექტორის შეკითხვის მიხედვით.":""),
    input:{...creativeBackground(input),...(followUp?{followUp}:{}),situation},openText:true,cacheSituationPrefix:true,
    schema:object({details:{type:"array",minItems:1,maxItems:6,items:text(240)}}),
    validate:value=>{
      const {details}=value as DetailSet
      return new Set(details.map(normalizeExcerpt)).size===details.length ? [] : ["Repeated fragment"]
    }}
}

export async function performTeamTask(work:TeamWork, task:TeamTask, ctx:TeamContext, reason:BrandReasoner, retained:string[]=[]):Promise<RecordValue> {
  const {stage,key} = task
  if (!pendingTeamTasks(work).some(t=>taskId(t)===taskId(task))) throw Error("Out-of-order team call")
  const {input,slots}=work
  if (stage==="brief") {
    const situations=Object.fromEntries(creativeSituations(input).map((s,i)=>["s"+(i+1),s]))
    const directions=Object.fromEntries(ctx.directions.map((d,i)=>["d"+(i+1),d]))
    if (!ctx.directions.length) throw Error("Missing weekly direction")
    const job=object({subject:one(Object.keys(situations).length?Object.keys(situations):["brand"]),
      directionKey:one(Object.keys(directions)),purpose:one(PURPOSES),reaction:text(280,4),signal:text(280,4)})
    return checked<Record<string,Assignment>>(reason,{step:"creative_brief",version:"team-strategist-v1",prompt:strategistPrompt,
      input:{business:input.business,objective:ctx.objective,directions,situations,slots,retained},
      schema:object(Object.fromEntries(slots.map(slot=>[slot.key,job])))})
  }
  const {commission,situation}=assignment(work,key)
  if (stage==="observer" || stage==="associator") return checked<DetailSet>(reason, detailCall(input,situation,stage))
  const draft=get<Take>(work,"director",key)
  if (stage==="more") {
    const {role,question}=draft!.followUp!
    return checked<DetailSet>(reason,detailCall(input,situation,role,{own:get<DetailSet>(work,role,key)!,question}))
  }
  if (stage==="check" || stage==="recheck") {
    return checkConcept(reason,ctx,work,key,finalTake(work,key)!.concept,commission,situation)
  }
  const prior = work.previousRepairs?.[key]?.at(-1)
  const options=object({role:one(["observer","associator"]),question:text(300)})
  const followUp = stage==="director" ? {...options,type:["object","null"]} : {type:"null"}
  const style = work.directorStyle ?? "original"
  const voice = [directorPrompt]
  if (style === "bold" || style === "curious") voice.push(boldDirection)
  if (style === "curious") voice.push(curiosityDirection)
  const suffix = style === "original" ? "" : "-" + style
  return checked<Take>(reason,{step:"creative_director",version:"team-"+stage+suffix+"-v1",
    prompt:voice.join("\n")+"\n"+(stage==="director"?firstPass:lastPass),
    input:{...creativeBackground(input),commission:creativeJob(commission),situation,
      observer:get(work,"observer",key),associator:get(work,"associator",key),
      ...(stage==="finish"?{draft,additionalDetails:get(work,"more",key)}:{}),
      ...(stage==="repair"?{original:prior?.take.concept ?? finalTake(work,key)!.concept,
        issues:(prior?.review ?? get<BankIdea>(work,"check",key)!).verdict.findings}:{}),
    },schema:object({concept:text(1600,12),followUp}),
    validate:v=>stage!=="director" && (v as Take).followUp!==null ? ["Finish this concept"] : []})
}

/** Save siblings under the same lease independently. A failed call cannot erase another role. */
export async function advanceTeam(work:TeamWork,ctx:TeamContext,reasonFor:(stage:TeamStage)=>BrandReasoner,
  save:(id:string,value:RecordValue)=>Promise<boolean>, retained:string[] = []) {
  const wave = pendingTeamTasks(work).slice(0,3)
  const results=await Promise.allSettled(wave.map(async task=>{
    const value=await performTeamTask(work,task,ctx,reasonFor(task.stage),retained)
    const id=taskId(task)
    if (!await save(id,value)) throw Error("MODEL_LOST_LEASE")
    work.records[id]=value
  }))
  for (const result of results) if(result.status==="rejected") throw result.reason
  return !pendingTeamTasks(work).length
}

/** Stage only unresolved repairs for an explicit owner retry. No implicit paid loop. */
export function holdForCorrection(work: TeamWork) {
  if (work.complete || pendingTeamTasks(work).length) return false
  let held = false
  for (const { key } of work.slots) {
    const review = get<BankIdea>(work, "recheck", key)
    const take = get<Take>(work, "repair", key)
    if (!review || !take || !blocked(review)) continue
    work.previousRepairs ??= {}
    const history = work.previousRepairs[key] ??= []
    history.push({ take, review })
    delete work.records["repair:" + key]
    delete work.records["recheck:" + key]
    held = true
  }
  return held
}

export function finishTeam(work:TeamWork,payload:PostsPayload) {
  if (pendingTeamTasks(work).length) throw Error("Incomplete creative work")
  const bank=[...(payload.ideaBank ?? [])]
  const directions:CreativeDirection[]=[...(payload.creative?.directions ?? [])]
  for (const {key,channel} of work.slots) {
    const review=accepted(work,key)!
    const {index,commission}=assignment(work,key)
    const concept=finalTake(work,key)!.concept
    if (blocked(review) || review.raw!==concept || review.id!==work.id+"/"+key || directions.some(d=>d.key===key))
      throw Error("Concept needs a specific editorial resolution")
    directions.push({key,commission,coreThought:concept,platforms:[channel],...(index===undefined?{}:{situationIndex:index})})
    bank.push(review)
  }
  payload.creative={mode:"directed",id:work.id,input:work.input,directions}
  payload.ideaBank=bank
  work.complete = true
  delete payload.needsCommissions
}
