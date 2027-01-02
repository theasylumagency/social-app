import { regularFeedPilot, regularFeedBrief } from "../../blueprints/social/regular-feed"
import { createHash } from "node:crypto"
import type { JsonSchema } from "../../blueprints/social/brand-discovery/schemas"
import { normalizeExcerpt, validateSchema } from "../../blueprints/social/brand-discovery/validation"
import type { F1State, Omission, Pitch, Score, Vote } from "../../blueprints/social/creative/f1"
import { creativeSituations, type CreativeExploration, type SituationWork } from "../../blueprints/social/creative/model"
import type { PostsPayload } from "../../blueprints/social/weekly-planning/posts"
import type { BrandModelCall, BrandReasoner } from "../../infrastructure/models/brand-reasoning"
import { creativeBackground, nextSituations } from "./creative"

const text = (maxLength: number) => ({ type: "string", minLength: 1, maxLength })
const optional = (maxLength: number) => ({ type: ["string","null"], minLength: 1, maxLength })
const object = (properties: Record<string, JsonSchema>) =>
  ({ type: "object", additionalProperties: false, properties, required: Object.keys(properties) })
const exact = (size: number, items: JsonSchema) => ({ type: "array", minItems: size, maxItems: size, items })
const oneOf = (values: string[]) => ({ type: "string", enum: values })

async function checked<T>(reason: BrandReasoner, call: BrandModelCall, check: (v: T) => string[] = () => []) {
  const validate = (v: unknown) => {
    const issues = validateSchema(v, call.schema)
    return issues.length ? issues : check(v as T)
  }
  const result = await reason<T>({ ...call, validate })
  if (validate(result).length) throw Error("MODEL_CONTRACT: Invalid F1 response")
  return result
}

export const freshF1 = (): F1State => ({ scores: [], owner: [], reader: [] })

// A separate observer can suggest a detail but cannot constrain a storyteller.
// Preserve the shared context through the end of the catalogue, including on
// models with explicit cache boundaries. Only one call per situation per wave.
export function nextWave(work: SituationWork) {
  if (work.reflections) {
    const pending = creativeSituations(work.input).map((_, i) => i)
      .filter(i => !Object.hasOwn(work.reflections!, String(i)))
    if (pending.length) return pending.slice(0, Object.keys(work.reflections).length ? 3 : 1)
  }
  return nextSituations(work)
}

export async function exploreF1(work: SituationWork, index: number, reason: BrandReasoner) {
  const situation = creativeSituations(work.input)[index]
  if (!work.reflections || !situation || work.results[index]) throw Error("Invalid F1 situation")
  const shared = creativeBackground(work.input)
  const common = { step: "creative_exploration", openText: true, cacheSituationPrefix: true }
  const reflection = work.reflections[index]
  if (!reflection) {
    const result = await checked<{ observation: string }>(reason, {
      ...common, version: "situation-observer-v1",
      prompt: (regularFeedPilot ? regularFeedBrief + "\n" : "") + "You are an independent philosophical observer of everyday life. What do you notice about people in the final situation? Give a short observation in Georgian, not a campaign or a story idea.",
      input: { ...shared, situation }, schema: object({ observation: text(500) }),
    })
    return result.observation
  }
  const result = await checked<{ ideas: Pitch[] }>(reason, {
    ...common, version: "situation-story-v1",
    prompt: regularFeedPilot ? regularFeedBrief + "\nTake the situation as a starting point. The reflection is optional. Give three distinct concise ideas in Georgian, each with a concrete anchor such as a detail, moment or observation. If a story can continue in a surprising new direction, give a next scene in series, otherwise null." :
      "You are a free storyteller. Explore this world in your own way. Take the final situation as a starting point. The reflection is optional. Give three distinct, concise ideas in Georgian. First name the concrete detail in or connected to the product or service that each story turns on. Where a story can continue, suggest one distinct next scene in series, otherwise null.",
    input: { ...shared, optionalReflection: reflection, situation },
    schema: object({ ideas: exact(3, object({ anchor: text(160), idea: text(540), series: optional(180) })) }),
  }, ({ideas}) => new Set(ideas.map(p => normalizeExcerpt(p.idea))).size === ideas.length ? [] : ["Give three distinct ideas"])
  return result.ideas
}

// Stable across resumes, but independent of the order in which parallel
// situations finish. Different readers see independent pseudonyms and order.
export function blindOrder<T extends { key: string }>(rows: T[], id: string, role: string) {
  const rank = (key: string) => createHash("sha256").update(JSON.stringify([id,role,key])).digest("hex")
  const ordered = rows.map(row => ({ row, rank: rank(row.key) })).sort((a,b)=>a.rank.localeCompare(b.rank))
  return ordered.map(({ row }, i) => ({ row, label: "a" + (i+1) }))
}

const scorePrompt = "Assess each anonymous pitch independently from its text. Human interest: 1 stock, 3 recognisable, 5 a vivid story a non-buyer would share or discuss. Commercial path: 1 none, 3 plausible, 5 a clear useful next step toward a decision. Never average them. In anchor, name the specific detail in the story. Strength 2 if removing it collapses the idea, 1 if decorative, 0 and null if absent. Series: a genuinely different next episode or null. These are opinions, not results. Return each label once."
const scoreSchema = (keys: string[]) => {
  const axis = { type:"integer", enum:[1,2,3,4,5] }
  return object({ scores: exact(keys.length, object({
    key: oneOf(keys), human: axis, commercial: axis, anchor: optional(140),
    strength: { type: "integer", enum: [0,1,2] }, series: optional(180),
  })) })
}

const roles = {
  reader: "Read as a curious visitor with no purchase planned. Choose the story you would share, remember or respond to.",
  owner: regularFeedPilot ? "Read as the owner. Choose the idea that most distinctly belongs to this brand and makes you curious to see more, even when the story is complete." : "Read as the owner. Choose the most promising story for a meaningful buyer decision and lasting value, not the most blatant sales copy.",
}

// One bounded, blind call per durable checkpoint. The editor and strategist
// cannot see jury votes before their choices are locked.
export async function advanceAssessment(state: F1State, creative: CreativeExploration, reason: BrandReasoner) {
  if (state.joint) return true
  const raw = creative.directions.filter(d => d.anchor !== undefined)
  if (!raw.length || raw.some(d => !d.anchor?.trim() || d.situationIndex === undefined))
    throw Error("Missing original F1 pitches")
  const done = new Set(state.scores.map(row => row.key))
  const batch = blindOrder(raw, creative.id, "score").filter(({row}) => !done.has(row.key)).slice(0,18)
  if (batch.length) {
    const aliases = new Map(batch.map(({row,label})=>[label,row.key]))
    const { scores } = await checked<{ scores: Score[] }>(reason, {
      step:"idea_axes", version:"idea-axes-v1", prompt:scorePrompt, schema:scoreSchema([...aliases.keys()]),
      input:{ pitches:batch.map(({row,label})=>({key:label, idea:row.coreThought})) },
    }, v => new Set(v.scores.map(r=>r.key)).size !== batch.length || v.scores.some(r=>(r.strength===0) !== (r.anchor===null))
      ? ["Every label once. Anchor is null exactly when strength is zero."] : [])
    state.scores.push(...scores.map(s=>({...s,key:aliases.get(s.key)!})))
    return false
  }
  for (const role of ["reader","owner"] as const) {
    const voted = new Set(state[role].map(v=>raw.find(d=>d.key===v.key)?.situationIndex))
    const groups = new Map<number, { key:string; idea:string }[]>()
    const lookup = new Map<string,string>()
    for (const {row,label} of blindOrder(raw,creative.id,role)) {
      const index = row.situationIndex!
      if (voted.has(index) || (!groups.has(index) && groups.size >= 40)) continue
      lookup.set(label,row.key)
      const group = groups.get(index) ?? []
      group.push({ key:label, idea:row.coreThought })
      groups.set(index,group)
    }
    if (!groups.size) continue
    const sets = [...groups.values()]
    const choices = Object.fromEntries(sets.map((set,i)=>["g"+i,object({ key: oneOf(set.map(s=>s.key)), reason:text(160) })]))
    const result = await checked<Record<string,Vote>>(reason, {
      step:"jury_"+role, version:"idea-jury-"+role+"-v1", schema:object(choices),
      prompt: roles[role]+" Choose one alternative in every group with one short concrete reason. No preference for input order or length.",
      input:Object.fromEntries(sets.map((set,i)=>["g"+i,set])),
    })
    state[role].push(...Object.values(result).map(v=>({...v,key:lookup.get(v.key)!})))
    return false
  }
  const owner = new Set(state.owner.map(v=>v.key))
  state.joint = state.reader.filter(v=>owner.has(v.key)).map(v=>v.key)
  return true
}

type AuditStage = "strategyAudit" | "plannerAudit"

/** Audit follows a durable selection. It can explain omissions but cannot
 * change choices or pass any unreviewed material into the writing queue. */
export async function auditOmissions(payload: PostsPayload, stage: AuditStage, strategy: unknown, reason: BrandReasoner) {
  const f = payload.f1
  if (!f?.joint || !payload.ideaShortlist || !payload.creative) throw Error("Incomplete F1 decision")
  if (f[stage]) return
  const planner = stage === "plannerAudit"
  if (planner && (!f.strategyAudit || !payload.outline)) throw Error("Missing locked plan")
  const raw = new Map(payload.creative.directions.map(d=>[d.key,d.coreThought]))
  const fixedChoice = planner
    ? payload.outline!.posts.map((p,i)=>({key:"p"+(i+1),title:p.title,reason:p.why}))
    : payload.ideaShortlist.map(s=>({...s,idea:raw.get(s.key) ?? payload.ideaQueue?.pending.find(d=>d.key===s.key)?.coreThought}))
  const included = new Set(planner
    ? payload.outline!.posts.map(p=>p.creativeDirectionKey)
    : payload.ideaShortlist.map(s=>s.key))
  const pending = f.pendingAudit ?? []
  const omitted = f.joint.filter(k=>!included.has(k) && !pending.some(row=>row.key===k))
  if (omitted.length) {
    const keys = omitted.slice(0,18)
    const action = object({
      key:oneOf(keys), preferred:fixedChoice.length ? oneOf(fixedChoice.map(c=>c.key)) : {type:"null"},
      reason:text(300), action:oneOf(["defer","close"]), revisit:optional(220),
    })
    const result = await checked<{decisions:Omission[]}>(reason, {
      step:planner?"why_planner":"why_strategist", version:planner?"why-planner-v1":"why-strategist-v1",
      prompt:"You are the "+(planner?"planner":"strategist")+". The selection is locked. Each unplaced pitch was the first choice of both readers. For every key, independently assess why a specific chosen story takes priority this week. Name its preferred key, or null when the selection is empty. Give a concrete reason. Distinguish never shortlisted from actual editor findings. Do not invent hidden motives. Defer requires a specific revisit condition. Close requires null revisit.",
      input:{ strategy, fixedChoice, unplaced: keys.map(key=>({
        key, idea:raw.get(key),
        ...(planner?{shortlisted:payload.ideaShortlist!.some(s=>s.key===key),editor:payload.ideaBank?.find(b=>b.key===key)?.verdict.state ?? null}:{}),
      })) },
      schema:object({ decisions:exact(keys.length,action) }),
    }, v => new Set(v.decisions.map(d=>d.key)).size !== keys.length ||
      v.decisions.some(d=>(d.action==="defer") !== !!d.revisit || (!fixedChoice.length && d.preferred !== null))
      ? ["Every omission once, revisit only for defer and a valid fixed choice."] : [])
    pending.push(...result.decisions)
    if (omitted.length>keys.length) { f.pendingAudit=pending; return }
  }
  f[stage]=pending
  delete f.pendingAudit
}
