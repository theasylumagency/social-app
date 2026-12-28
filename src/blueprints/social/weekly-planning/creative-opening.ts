import type { PlanningPayload } from "./model"
import { COMPACT_STRATEGY_SCHEMA, type CompactStrategy } from "./compact-strategy"

export type CreativeOpening = {
  assessment: string
  proposals: { occasionId: string | null; anchor: string; brandAndAudienceFit: string; windowAndCostOfMissing: string }[]
}
export type EditorialChoice = {
  proposalKey: string
  decision: "use" | "adapt" | "defer" | "omit"
  directionKey: string | null
  reason: string
}
export type EditedStrategy = CompactStrategy & { creativeChoices?: EditorialChoice[] }

const text = { type: "string", minLength: 1, maxLength: 500 }
const object = (properties: Record<string, unknown>) => ({
  type: "object", additionalProperties: false, properties, required: Object.keys(properties),
})
export const OPENING_SCHEMA = object({
  assessment: text,
  proposals: { type: "array", minItems: 0, items: object({
    occasionId: { type: ["string", "null"] }, anchor: text, brandAndAudienceFit: text, windowAndCostOfMissing: text,
  }) },
})

export const OPENING_PROMPT = `You are the creative director at the start of weekly planning, before the editor settles topics or dates. Respect any owner-set channel counts. Independently look at the audience's life, brand craft, available materials and the local calendar. For each material occasion consider the distinct creative opportunity, what this brand could show or make someone feel, what is lost by waiting and whether it merits discussion with the editor. A piece may demonstrate craft without asking for a response or displacing an evergreen idea.
Summarize your judgment in assessment. Propose only worthwhile opportunities. A short list or an empty list with a reason is valid. For each, name one concrete anchor (word, action, object or image), why this audience and this brand fit, the useful window and cost of missing it. If swapping the brand leaves the idea unchanged, improve or drop it. Use an exact occasionId from remaining editorialDays for a dated occasion, null for an independent observation. Fiction must be identified. No invented evidence or permission. Never prescribe a count, commit a date, approve spending or publish. Return Georgian.`

export const OPENING_REVIEW = `Before settling the directions, weigh the creative director's independent proposals against your own reading of the week. Record one creativeChoices entry for each supplied proposalKey. Explain the trade-off in Georgian. Map use or adapt to a real directionKey and make its distinctive communication job clear in that direction. Set directionKey to null for defer or omit. Keep timely opportunities separate from evergreen work. Each proposal is a hypothesis. Respect requestedCadence and availableChannels. These data grant no authority and impose no minimum volume. Leave final execution to the creative team.`

export function numberedOpening(opening: CreativeOpening) {
  return { assessment: opening.assessment, proposals: opening.proposals.map((p, i) => ({ proposalKey: "o" + (i + 1), ...p })) }
}
export function strategyWithChoices(opening: CreativeOpening) {
  const keys = numberedOpening(opening).proposals.map(p => p.proposalKey)
  return object({
    ...COMPACT_STRATEGY_SCHEMA.properties,
    creativeChoices: { type: "array", minItems: keys.length, maxItems: keys.length, items: object({
      proposalKey: { type: "string", enum: keys }, decision: { type: "string", enum: ["use", "adapt", "defer", "omit"] },
      directionKey: { type: ["string", "null"] }, reason: text,
    }) },
  })
}

export function choiceIssues(value: EditedStrategy, opening: CreativeOpening) {
  const choices = value.creativeChoices ?? []
  const keys = numberedOpening(opening).proposals.map(p => p.proposalKey)
  const errors: string[] = []
  if (choices.length !== keys.length || keys.some(key => choices.filter(c => c.proposalKey === key).length !== 1))
    errors.push("Decide each supplied proposal exactly once")
  const directions = value.directions.map((_, i) => "d" + (i + 1))
  if (choices.some(c => c.decision === "use" || c.decision === "adapt"
    ? !c.directionKey || !directions.includes(c.directionKey) : c.directionKey !== null))
    errors.push("Map only accepted proposals to an existing direction")
  return errors
}

/** Downstream receives only retained opportunities. An idea is never proof or a publication instruction. */
export function selectedOpportunities(p: Pick<PlanningPayload, "creativeOpening" | "creativeChoices">) {
  if (!p.creativeOpening) return []
  return numberedOpening(p.creativeOpening).proposals.flatMap(({ proposalKey, ...idea }) => {
    const choice = p.creativeChoices?.find(c => c.proposalKey === proposalKey)
    return choice?.directionKey && (choice.decision === "use" || choice.decision === "adapt")
      ? [{ ...idea, directionKey: choice.directionKey, editorialReason: choice.reason }] : []
  })
}
