import { regularFeedPilot } from "../../blueprints/social/regular-feed"
import { creativeProduction } from "../../blueprints/social/weekly-planning/production"
import { createHash, randomUUID } from "node:crypto"
import type { JsonSchema } from "../../blueprints/social/brand-discovery/schemas"
import { normalizeExcerpt, validateSchema } from "../../blueprints/social/brand-discovery/validation"
import { creativeSituations, type CreativeInput, type CreativeDirection } from "../../blueprints/social/creative/model"
import { PURPOSES, creativeJob, detailPrompts, directorPrompt, boldDirection, curiosityDirection, type DirectorStyle, firstPass, lastPass, strategistPrompt,
  type Assignment, type Commission, type DetailSet, type DetailRole, type Take, type TeamStage,
  candidatePrompt, candidatePrompts, selectionPrompt, pairRepairPrompt, type Candidate, type Selection, type PilotArm,
  type TeamTask, type TeamWork } from "../../blueprints/social/creative/team"
import type { PlanningRun } from "../../blueprints/social/weekly-planning/model"
import { countPostChannels, isPostCadence, type PostsPayload } from "../../blueprints/social/weekly-planning/posts"
import { channelPlanCadence } from "../../blueprints/social/weekly-planning/channel-plan"
import type { BrandModelCall, BrandReasoner } from "../../infrastructure/models/brand-reasoning"
import type { BankIdea } from "../../blueprints/social/ideas"
import { creativeBackground } from "./creative"
import { checkConcept } from "./team-check"

const text = (maxLength: number, minLength=1) => ({type:"string", minLength, maxLength})
const one = (values: readonly string[]) => ({type:"string",enum:values})
const object = (properties: Record<string, JsonSchema>) =>
  ({type:"object", additionalProperties:false, properties, required:Object.keys(properties)})
export type TeamContext = {sources?:{ref:string;excerpt:string}[]} & Pick<PlanningRun,"brandId"|"week"> & Pick<PlanningRun["payload"],"directions"|"objective"|"operatingRules"|"production">
type RecordValue = TeamWork["records"][string]
export const taskId = ({stage,key}: TeamTask) => stage + ":" + key
const get = <T extends RecordValue>(w: TeamWork, stage:TeamStage, key:string) => w.records[taskId({stage,key})] as T | undefined

type PilotContext = Pick<TeamContext, "brandId" | "week">
// Each channel's slots are contiguous. Alternate arms within them, invert the
// starting arm each week and alternate which author is shown as A in pairs.
function allocatePilot({ brandId, week }: PilotContext, slots: TeamWork["slots"], previous?: TeamWork["pilot"]) {
  const offset = createHash("sha256").update(brandId).digest()[0]! + Math.floor(Date.parse(week) / 604800000)
  const plan: Record<string, PilotArm> = { ...previous }
  for (const { key } of slots) {
    const position = offset + Number(key.slice(1))
    plan[key] ??= position % 2 ? { arm: "synthesis" }
      : { arm: "pair", first: position % 4 ? "associator" : "observer" }
  }
  return plan
}

// Bound a single strategist response, never a week's volume. Only allocate
// slots that can be briefed now, even for a very large owner-supplied number.
function allocateBrief(work: TeamWork, offset: number, trial?: PilotContext) {
  const slots: TeamWork["slots"] = []
  for (const row of work.remaining ?? []) {
    while (row.count > 0 && slots.length < 12) {
      if (!Number.isSafeInteger(++offset)) throw Error("Invalid commission index")
      slots.push({ key: "c" + offset, channel: row.channel })
      row.count--
    }
  }
  if (!work.remaining?.some(row => row.count)) delete work.remaining
  work.slots.push(...slots)
  if (trial) work.pilot = allocatePilot(trial, slots, work.pilot)
}

/** A new cadence allocates only missing jobs. Prior notes remain private and cannot be overwritten. */
export function startTeam(input: CreativeInput, payload: PostsPayload, style: DirectorStyle = "original", trial?: PilotContext): TeamWork {
  if (!payload.channelPlan || payload.f1 || payload.situationWork || (payload.creative && payload.creative.mode !== "directed"))
    throw Error("Incompatible team protocol")
  const kept = countPostChannels(payload.outline?.posts ?? [])
  const records = payload.team?.records ?? {}
  if (!isPostCadence(channelPlanCadence(payload.channelPlan))) throw Error("Invalid channel counts")
  let n = 0
  for (const id of Object.keys(records)) n = Math.max(n, Number(id.split(":c")[1]) || 0)
  for (const d of payload.creative?.directions ?? []) n = Math.max(n, Number(d.key.slice(1)) || 0)
  const remaining = payload.channelPlan.channels.map(({channel,count}) => ({channel,count: count - (kept[channel] ?? 0)}))
  if (remaining.some(r => !Number.isSafeInteger(r.count) || r.count < 0)) throw Error("Invalid commission counts")
  // Keep the earlier voice on a resumed or expanded week, including pre-style snapshots.
  const directorStyle = payload.team ? (payload.team.directorStyle ?? "original") : style
  const previous = payload.team?.pilot
  const work: TeamWork = {version:1, directorStyle, id:payload.creative?.id ?? randomUUID(), input, records, slots: [], remaining,
    ...(previous ? { pilot: previous } : {}),
    ...(payload.team?.previousPairs ? { previousPairs: payload.team.previousPairs } : {}),
    ...(payload.team?.previousRepairs ? { previousRepairs: payload.team.previousRepairs } : {}) }
  allocateBrief(work, n, previous || (!payload.team && !payload.creative) ? trial : undefined)
  if (!work.slots.length) throw Error("Missing commissions")
  return work
}

export function declinedByDirector(work: TeamWork, key: string) {
  return work.pilot?.[key]?.arm === "pair" && get<Take>(work, "director", key)?.selection?.choice === "neither"
}

/** Archive the declined pair before an explicit retry. Keep the shared brief and allocation. */
export function resetDeclinedPair(work: TeamWork, key: string) {
  if (!declinedByDirector(work, key)) return false
  const observer = get<Candidate>(work, "observer", key)
  const associator = get<Candidate>(work, "associator", key)
  if (!observer || !associator) throw Error("Missing declined candidates")
  work.previousPairs ??= {}
  const history = work.previousPairs[key] ??= []
  history.push({ observer, associator, director: get<Take>(work, "director", key)! })
  for (const stage of ["observer", "associator", "director"]) delete work.records[stage + ":" + key]
  return true
}

function sheet(work: TeamWork) {
  const rows: Record<string, Assignment> = {}
  for (const [id, record] of Object.entries(work.records)) {
    if (id.startsWith("brief:")) Object.assign(rows, record)
  }
  return rows
}
const finalTake = (work:TeamWork,key:string) => get<Take>(work,"repair",key) ?? get<Take>(work,"finish",key) ?? get<Take>(work,"director",key)
const accepted = (work:TeamWork,key:string) => get<BankIdea>(work,"recheck",key) ?? get<BankIdea>(work,"check",key)
const blocked = (check:BankIdea) => check.verdict.state === "blocked" || check.verdict.state === "in_review"

export function pendingTeamTasks(work:TeamWork): TeamTask[] {
  const assignments = sheet(work)
  const pendingBrief = work.slots.find(slot => !assignments[slot.key])
  if (pendingBrief) return [{stage:"brief",key:pendingBrief.key}]
  const tasks: TeamTask[] = []
  for (const {key} of work.slots) {
    if (declinedByDirector(work, key)) continue
    const missing = (["observer","associator"] as const).filter(role=>!get(work,role,key))
    const draft = get<Take>(work,"director",key)
    const check = get<BankIdea>(work,"check",key)
    if (work.channelAuthors && !draft) throw Error("Missing channel decision")
    if (!work.channelAuthors && missing.length) tasks.push(...missing.map(stage=>({stage,key})))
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
  const input = ctx.production ? { ...work.input, production: ctx.production } : work.input
  if (stage==="brief") {
    const assigned = sheet(work)
    const slots = work.slots.filter(slot => !assigned[slot.key])
    const earlier = work.slots.flatMap(slot => assigned[slot.key] ? [assigned[slot.key]!.reaction] : []).slice(-36)
    const situations=Object.fromEntries(creativeSituations(input).map((s,i)=>["s"+(i+1),s]))
    const directions=Object.fromEntries(ctx.directions.map((d,i)=>["d"+(i+1),d]))
    if (!ctx.directions.length) throw Error("Missing weekly direction")
    const job=object({subject:one(Object.keys(situations).length?Object.keys(situations):["brand"]),
      directionKey:one(Object.keys(directions)),purpose:one(regularFeedPilot ? PURPOSES.filter(p=>p!=="sale") : PURPOSES),reaction:text(280,4),signal:text(280,4)})
    return checked<Record<string,Assignment>>(reason,{step:"creative_brief",version:"team-strategist-v1",prompt:strategistPrompt,
      input:{business:input.business,...creativeProduction(input.production),objective:ctx.objective,directions,situations,slots,retained:[...retained.slice(-36), ...earlier]},
      schema:object(Object.fromEntries(slots.map(slot=>[slot.key,job])))})
  }
  const {commission,situation}=assignment(work,key)
  const arm = work.pilot?.[key]
  if (arm?.arm === "pair" && (stage === "observer" || stage === "associator" || stage === "director")) {
    const brief = { ...creativeBackground(input), commission: creativeJob(commission), situation }
    if (stage !== "director") {
      const previous = work.previousPairs?.[key]?.at(-1)?.[stage]
      return checked<Candidate>(reason, {
        step: "creative_exploration", version: "team-pair-" + stage + "-v1",
        prompt: candidatePrompts[stage] + "\n" + candidatePrompt + (previous ? " სცადე შენი წინა ვერსიისგან განსხვავებული ჩანაფიქრი." : ""),
        input: { ...brief, ...(previous ? { previous } : {}) },
        openText: true, cacheSituationPrefix: true, schema: object({ concept: text(1600, 12) }),
      })
    }
    const candidates = {
      A: get<Candidate>(work, arm.first, key)!.concept,
      B: get<Candidate>(work, arm.first === "observer" ? "associator" : "observer", key)!.concept,
    }
    const decision = await checked<Omit<Selection, "selected">>(reason, {
      step: "creative_director", version: "team-pair-director-v1", prompt: selectionPrompt,
      input: { ...brief, candidates },
      schema: object({ choice: one(["A", "B", "both", "neither"]), reason: text(360, 4) }),
    })
    // A true tie keeps A, whose author is counterbalanced. Never splice the candidates.
    const selected = decision.choice === "neither" ? null : decision.choice === "both" ? "A" : decision.choice
    return { concept: selected ? candidates[selected] : "", followUp: null,
      selection: { ...decision, selected } } satisfies Take
  }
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
  if (work.channelAuthors && stage === "repair") {
    return checked<Take>(reason,{step:"channel_repair", version:"channel-repair-v1",
      prompt:"You are the author for the specified channel. Repair only the recorded factual, safety or feasibility issue. Preserve the goal and creative freedom. Make no new promises. Return followUp null.",
      input:{...creativeBackground(input),commission:creativeJob(commission),situation,
        original:prior?.take.concept ?? draft!.concept,issues:(prior?.review ?? get<BankIdea>(work,"check",key)!).verdict.findings},
      schema:object({concept:text(1600,12),followUp:{type:"null"}})})
  }
  const options=object({role:one(["observer","associator"]),question:text(300)})
  const followUp = stage==="director" ? {...options,type:["object","null"]} : {type:"null"}
  const style = work.directorStyle ?? "original"
  const voice = [directorPrompt]
  if (style === "bold" || style === "curious") voice.push(boldDirection)
  if (style === "curious") voice.push(curiosityDirection)
  const suffix = style === "original" ? "" : "-" + style
  const pairRepair = arm?.arm === "pair" && stage === "repair"
  return checked<Take>(reason,{step:"creative_director",version:pairRepair ? "team-pair-repair-v1" : "team-"+stage+suffix+"-v1",
    prompt:pairRepair ? pairRepairPrompt : voice.join("\n")+"\n"+(stage==="director"?firstPass:lastPass),
    input:{...creativeBackground(input),commission:creativeJob(commission),situation,
      ...(pairRepair ? {} : {observer:get(work,"observer",key),associator:get(work,"associator",key)}),
      ...(stage==="finish"?{draft,additionalDetails:get(work,"more",key)}:{}),
      ...(stage==="repair"?{original:prior?.take.concept ?? finalTake(work,key)!.concept,
        issues:(prior?.review ?? get<BankIdea>(work,"check",key)!).verdict.findings}:{}),
    },schema:object({concept:text(1600,12),followUp}),
    validate:v=>stage!=="director" && (v as Take).followUp!==null ? ["Finish this concept"] : []})
}

/** Save siblings under the same lease independently. A failed call cannot erase another role. */
export async function advanceTeam(work:TeamWork,ctx:TeamContext,reasonFor:(stage:TeamStage)=>BrandReasoner,
  save:(id:string,value:RecordValue)=>Promise<boolean>, retained:string[] = []) {
  // A saved brief can survive lease expiry before the next slots are checkpointed.
  if (work.remaining && !pendingTeamTasks(work).some(t => t.stage === "brief")) {
    allocateBrief(work, Number(work.slots.at(-1)!.key.slice(1)), work.pilot ? ctx : undefined)
  }
  const wave = pendingTeamTasks(work).slice(0,3)
  const results=await Promise.allSettled(wave.map(async task=>{
    const value=await performTeamTask(work,task,ctx,reasonFor(task.stage),retained)
    const id=taskId(task)
    if (!await save(id,value)) throw Error("MODEL_LOST_LEASE")
    work.records[id]=value
  }))
  for (const result of results) if(result.status==="rejected") throw result.reason
  if (work.remaining && wave[0]?.stage === "brief")
    allocateBrief(work, Number(work.slots.at(-1)!.key.slice(1)), work.pilot ? ctx : undefined)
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

/** A missing check or mismatched record is a protocol failure, never a reason to shrink a week. */
export function finishTeam(work:TeamWork,payload:PostsPayload, isolate = false) {
  const held: NonNullable<PostsPayload["heldConcepts"]> = []
  if (new Set(work.slots.map(s => s.key)).size !== work.slots.length || work.complete)
    throw Error("Duplicate or completed commission")
  if (work.remaining || pendingTeamTasks(work).length) throw Error("Incomplete creative work")
  const bank=[...(payload.ideaBank ?? [])]
  const directions:CreativeDirection[]=[...(payload.creative?.directions ?? [])]
  for (const {key,channel} of work.slots) {
    if (isolate && declinedByDirector(work, key)) {
      if (directions.some(d => d.key === key) || !sheet(work)?.[key] ||
        !get(work,"observer",key) || !get(work,"associator",key)) throw Error("Invalid declined commission")
      held.push({ key, channel, reason: "neither" })
      continue
    }
    const review=accepted(work,key)
    const {index,commission}=assignment(work,key)
    const concept=finalTake(work,key)!.concept
    if (isolate && review && blocked(review) && review.raw === concept && review.id === work.id + "/" + key
      && get(work,"repair",key) && get(work,"recheck",key) && !directions.some(d => d.key === key)) {
      held.push({ key, channel, reason: "correction" })
      continue
    }
    if (!review || blocked(review) || review.raw!==concept || review.id!==work.id+"/"+key || directions.some(d=>d.key===key))
      throw Error("Concept needs a specific editorial resolution")
    // Never revive a superseded draft after a factual or safety correction.
    const selection=payload.editorial?.selections?.[key]
    if (selection?.original && selection.concept!==concept) delete selection.original
    directions.push({key,commission,coreThought:concept,platforms:[channel],...(index===undefined?{}:{situationIndex:index})})
    bank.push(review)
  }
  payload.creative={mode:"directed",id:work.id,input:work.input,directions}
  payload.ideaBank=bank
  if (held.length) payload.heldConcepts = held
  else delete payload.heldConcepts
  work.complete = true
  delete payload.needsCommissions
}

/** Only from a locked, unapproved batch on a deliberate, versioned retry. */
export function reopenHeldConcepts(payload: PostsPayload) {
  const { team, heldConcepts: held, outline, review } = payload
  if (!held?.length || !team?.complete || payload.creative?.mode !== "directed" || !review || !outline ||
    review.issues.some(i => i.severity === "blocking") || pendingTeamTasks(team).length ||
    outline.posts.some((_, i) => !payload.copies["p" + (i + 1)]))
    throw Error("ჯერ დაასრულეთ მიმდინარე პოსტების გასწორება.")
  const slots = team.slots.filter(s => held.some(h => h.key === s.key && h.channel === s.channel))
  if (slots.length !== held.length || slots.some(({ key }) => {
    const recheck = get<BankIdea>(team, "recheck", key)
    const repair = get<Take>(team, "repair", key)
    return payload.creative?.directions.some(d => d.key === key) || !sheet(team)?.[key] ||
      !(declinedByDirector(team, key) || (repair && recheck && blocked(recheck)
        && recheck.id === team.id + "/" + key && recheck.raw === repair.concept))
  })) throw Error("Invalid held commission")
  team.briefKey ??= team.slots[0]!.key
  team.slots = slots
  delete team.complete
  holdForCorrection(team)
  for (const slot of slots) resetDeclinedPair(team, slot.key)
  if (!pendingTeamTasks(team).length) throw Error("No commissions to resume")
  if (outline.posts.length) payload.retainedReview = { count: outline.posts.length, review }
  payload.repairs = 0
  delete payload.heldConcepts
}
