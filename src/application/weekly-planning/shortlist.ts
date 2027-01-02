import { regularFeedPilot, regularFeedPrinciples, regularFeedReview } from "../../blueprints/social/regular-feed"
import { cadenceTotal } from "../../blueprints/social/weekly-planning/posts"
import { blindOrder } from "./f1"
import type { F1State } from "../../blueprints/social/creative/f1"
import { commercialProjection } from "../../blueprints/social/brand-discovery/commercial"
import { normalizeExcerpt, validateSchema } from "../../blueprints/social/brand-discovery/validation"
import { creativeSituations, type CreativeExploration } from "../../blueprints/social/creative/model"
import { channelPlanCadence, type WeeklyChannelPlan } from "../../blueprints/social/weekly-planning/channel-plan"
import { isPostCadence } from "../../blueprints/social/weekly-planning/posts"
import type { BrandReasoner } from "../../infrastructure/models/brand-reasoning"
import type { IdeaQueue, ReviewContext } from "./idea-bank"

type Selection = { key: string; reason: string }
type Shortlist = { selected: Selection[]; reserve?: F1State["reserve"] }

const prompt = `You are UNDA's strategic director. Evaluate ideas against the weekly outcome. Leave the creative execution to the authors. Compare all supplied ideas for this week. Return the strongest distinct directions in order of strategic value, up to limit. Fewer or none is valid.
Look for a distinctive story or visual in an ordinary situation, a human reason to share or respond, and ${regularFeedPilot ? "a reason for the same reader to return voluntarily." : "a credible path from attention to a useful commercial next step."} Consider the brand's positioning, weekly objective and channel roles. An unexpected connection can earn attention without becoming the brand's main subject. Assess the promise of the underlying idea even if its execution needs reframing.
Compare concrete alternatives and reasons to wait where they matter. If an idea relies on a specific product difference, identify the relevant property and its buyer consequence. Do not infer physical differences from prices or model numbers. Preserve an interesting mechanism when its literal comparison still needs verification. Observed prices are internal context only, not claims. Preserve human-interest ideas even when no purchase is appropriate. The buyer situations are hypotheses. The situationIndex is zero-based. Do not mistake input position, frequency, length or ease of production for value. Compare similar ideas together and choose the strongest rendition. Do not allocate quotas by situation or category.
Copy each selected key exactly once and explain its specific strategic value concisely in Georgian. Do not rewrite, approve, check facts, predict results or decide publication. An independent editor evaluates selected material later.`

const f1Selection = (regularFeedPilot ? "Human interest is advisory." : "Human and commercial are independent advisory axes 1–5.") + " Strength is the dependence on the visible anchor, 0 absent, 1 decorative, 2 essential. No averages or thresholds. " + (regularFeedPilot ? "Keep the most surprising human story." : "Preserve options for two different buyer decisions where appropriate and keep the most surprising human story.") + " Save up to two distinct ideas outside the selection in reserve with a reason and specific trigger to revisit. Do not see a missing score on a recalled idea as a penalty."
function shortlistSchema(limit: number, f1: boolean) {
  return {
    type: "object", additionalProperties: false, required: f1 ? ["selected","reserve"] : ["selected"],
    properties: {
      ...(f1 ? { reserve: {
        type:"array", minItems:0, maxItems:2, items:{
          type:"object", additionalProperties:false, required:["key","reason","trigger"],
          properties:{key:{type:"string"},reason:{type:"string",minLength:1,maxLength:350},trigger:{type:"string",minLength:1,maxLength:250}},
        },
      } } : {}),
      selected: {
        type: "array", minItems: 0, maxItems: limit, items: {
          type: "object", additionalProperties: false, required: ["key", "reason"],
          properties: { key: { type: "string" }, reason: { type: "string", minLength: 1, maxLength: 350 } },
        },
      },
    },
  }
}

/**
 * Only fresh queues enter here. Persist the reduced queue and ranked reasons
 * together before reviewing. Raw exploration and historical lineage stay intact.
 */
export async function shortlistIdeas(
  initial: IdeaQueue, creative: CreativeExploration, ctx: ReviewContext, channelPlan: WeeklyChannelPlan, reason: BrandReasoner, f1?: F1State,
): Promise<{ queue: IdeaQueue; selected: Selection[]; reserve?: F1State["reserve"] }> {
  if (initial.reviewed.length || initial.adapted) throw Error("Cannot shortlist a review in progress")
  const cadence = channelPlanCadence(channelPlan)
  if (!isPostCadence(cadence)) throw Error("Invalid cadence for idea selection")
  const situations = creativeSituations(creative.input)
  const source = new Map(creative.directions.map(d => [d.key, d]))
  const pending = new Map(initial.pending.map(d => [d.key, d]))
  const transform = new Map(initial.transform?.map(row => [row.key, row]))
  const directions = [
    ...initial.pending.map(({ key, coreThought, prior }) => {
      if (prior && (prior.brandId !== ctx.brandId || prior.recall !== "review" || prior.raw !== coreThought))
        throw Error("Invalid review candidate")
      const raw = source.get(key)
      if (prior ? !!raw : raw?.coreThought !== coreThought) throw Error("Invalid exploration candidate")
      const situationIndex = raw?.situationIndex
      if (situationIndex !== undefined && !situations[situationIndex]) throw Error("Unknown buyer situation")
      return { key, coreThought, situationIndex }
    }),
    ...(initial.transform ?? []).map(row => {
      if (row.brandId !== ctx.brandId || row.recall !== "transform" || source.has(row.key))
        throw Error("Invalid transformation candidate")
      return { key: row.key, coreThought: row.raw }
    }),
  ]
  const thoughts = new Map(directions.map(d => [d.key, normalizeExcerpt(d.coreThought)]))
  if (thoughts.size !== directions.length || source.size !== creative.directions.length ||
      creative.directions.some(d => !pending.has(d.key)) ||
      directions.some(d => !d.key.trim() || !d.coreThought.trim())) throw Error("Ambiguous shortlist input")

  // One primary and one alternative per placement, shared across the week.
  const limit = Math.min(2 * (cadenceTotal(cadence)), new Set(thoughts.values()).size)
  const queue: IdeaQueue = { pending: [], reviewed: [], transform: [], adapted: false }
  if (!limit) return { queue, selected: [] }
  if (f1 && (!f1.joint || creative.directions.some(d => !f1.scores.some(s => s.key === d.key))))
    throw Error("Missing F1 assessment")
  const ordered = f1 ? blindOrder(directions, creative.id, "shortlist") : directions.map(row=>({row,label:row.key}))
  const aliases = new Map(ordered.map(({row,label})=>[label,row.key]))
  const presented = ordered.map(({row,label})=>{
    const score = f1?.scores.find(s => s.key === row.key)
    const assessment = regularFeedPilot && score ? {human:score.human, anchor:score.anchor, strength:score.strength, series:score.series} : score
    return { ...row, ...(assessment ?? {}), key:label }
  })
  const schema = shortlistSchema(limit, !!f1)
  const validate = (value: unknown) => {
    const errors = validateSchema(value, schema)
    if (errors.length) return errors
    const seen = new Set<string>()
    const list = value as Shortlist
    for (const { key } of [...list.selected,...(list.reserve ?? [])]) {
      const text = thoughts.get(aliases.get(key)!)
      if (!text) errors.push("Select only supplied keys")
      else if (seen.has(text)) errors.push("Select each distinct idea once")
      else seen.add(text)
    }
    return errors
  }
  const result = await reason<Shortlist>({
    step: "idea_shortlist", version: f1 ? "idea-shortlist-f1-v2" : "idea-shortlist-v3", prompt:prompt + (f1 ? " "+f1Selection : "") +
      (regularFeedPilot ? "\n"+regularFeedPrinciples+"\n"+regularFeedReview : ""),
    input: { business: creative.input.business, ...commercialProjection(creative.input), week: ctx.week, strategy: ctx.strategy, channelPlan, limit, situations, directions:presented },
    schema, validate,
  })
  const errors = validate(result)
  if (errors.length) throw Error("Invalid idea shortlist: " + errors.join(", "))
  const selected = result.selected.map(r=>({...r,key:aliases.get(r.key)!}))
  const reserve = result.reserve?.map(r=>({...r,key:aliases.get(r.key)!}))
  for (const { key } of selected) {
    const fresh = pending.get(key)
    if (fresh) queue.pending.push(fresh)
    else queue.transform!.push(transform.get(key)!)
  }
  return { queue, selected, ...(reserve ? {reserve} : {}) }
}
