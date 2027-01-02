import { regularFeedPilot } from "../../blueprints/social/regular-feed"
import { creativeProduction } from "../../blueprints/social/weekly-planning/production"
import { commercialProjection } from "../../blueprints/social/brand-discovery/commercial"
import { randomUUID } from "node:crypto"
import type { BrandDossier } from "../../blueprints/social/brand-discovery/model"
import { AUDIENCE_RESEARCH_PROMPT, AUDIENCE_RESEARCH_SCHEMA, businessObservations, describeSituation, validateAudienceResearch, type AudienceResearch } from "../../blueprints/social/creative/audience-research"
import type { BrandReasoner } from "../../infrastructure/models/brand-reasoning"
import { creativeSituations, type SituationWork, CREATIVE_EXPLORATION_SCHEMA, type CreativeExploration, type CreativeIdeas, type CreativeInput } from "../../blueprints/social/creative/model"
import { CREATIVE_EXPLORATION_PROMPT } from "../../blueprints/social/creative/prompts"

export async function researchAudienceSituations(basis: BrandDossier, reason: BrandReasoner): Promise<AudienceResearch> {
  const input = businessObservations(basis)
  return reason<AudienceResearch>({
    step: "audience_research", version: "audience-research-v1",
    prompt: AUDIENCE_RESEARCH_PROMPT, input, schema: AUDIENCE_RESEARCH_SCHEMA,
    validate: value => validateAudienceResearch(value as AudienceResearch, input),
  })
}

export function creativeBackground(input: CreativeInput) {
  // Project the model input explicitly. Channel eligibility is downstream metadata.
  const { business, offers, observations, calendar, assortment } = input
  const catalog = assortment && {
    scope: assortment.scope, categories: assortment.categories, observedItems: assortment.observedItems,
    omittedNames: assortment.observedItems, omittedCategories: assortment.omittedCategories,
    groups: [],
  }
  // Labels about tone are editorial metadata, not part of discovery.
  const background = calendar && {
    country: calendar.country, edition: calendar.edition, timeZone: calendar.timeZone,
    week: calendar.week, from: calendar.from, to: calendar.to,
    events: calendar.events.map(event => ({
      title: event.title, category: event.category, area: event.area, context: event.context, timing: event.timing,
      ...("date" in event ? { date: event.date } : { months: event.months }),
    })),
  }
  return {
    business, offers: offers?.map(({ name, description }) => ({ name, description })), observations,
    ...commercialProjection(input), ...creativeProduction(input.production),
    calendar: background, ...(catalog ? { assortment: catalog } : {}),
  }
}

export async function exploreCreativeDirections(input: CreativeInput, reason: BrandReasoner): Promise<CreativeExploration> {
  const result = await reason<CreativeIdeas>({
    step: "creative_exploration", version: "creative-exploration-v4",
    prompt: CREATIVE_EXPLORATION_PROMPT, input: {
      ...creativeBackground(input),
      audiences: input.audiences.map(({ name, situation }) => ({ name, situation })),
      ...(input.audienceHypotheses ? { audienceHypotheses: input.audienceHypotheses.map(describeSituation) } : {}),
    },
    schema: CREATIVE_EXPLORATION_SCHEMA, openText: true,
  })
  return {
    id: randomUUID(), mode: "open", input,
    directions: result.ideas.map((coreThought, i) => ({
      key: `c${i + 1}`, coreThought, platforms: [...input.platforms],
    })),
  }
}

/** The catalog and calendar remain shared. Only the final situation varies between requests. */
export async function exploreSituation(input: CreativeInput, index: number, reason: BrandReasoner) {
  const situation = creativeSituations(input)[index]
  if (!situation) throw Error("Unknown buyer situation")
  const result = await reason<CreativeIdeas>({
    step: "creative_exploration", version: "creative-situation-v1",
    prompt: CREATIVE_EXPLORATION_PROMPT + (regularFeedPilot ? " Give two or three distinct ideas inspired by the audience's life in the situation at the end." : " Give two or three distinct ideas for the one buyer situation at the end."),
    input: { ...creativeBackground(input), situation },
    cacheSituationPrefix: true, openText: true,
    schema: { ...CREATIVE_EXPLORATION_SCHEMA, properties: {
      ideas: { type: "array", minItems: 2, maxItems: 3, items: { type: "string" } },
    } },
    validate: value => {
      const { ideas } = value as CreativeIdeas
      return new Set(ideas.map(t => t.normalize("NFKC").trim())).size === ideas.length ? [] : ["Give distinct ideas"]
    },
  })
  return result.ideas
}

/** Prime the shared prefix once. Later waves are bounded and resume only missing slots. */
export function nextSituations(work: SituationWork) {
  const missing = creativeSituations(work.input).map((_, i) => i).filter(i => !Object.hasOwn(work.results, String(i)))
  return missing.slice(0, Object.keys(work.results).length ? 3 : 1)
}

export function completeSituations(work: SituationWork): CreativeExploration {
  const { input, results } = work
  const situations = creativeSituations(input)
  if (!situations.length || nextSituations(work).length) throw Error("Incomplete situation exploration")
  const directions = situations.flatMap((_, situationIndex) => {
    const ideas = results[situationIndex]!
    if (!Array.isArray(ideas) || ideas.length < 2 || ideas.length > 3) throw Error("Invalid situation result")
    return ideas.map(pitch => {
      const shared = { situationIndex, platforms: [...input.platforms] }
      if (!work.reflections && typeof pitch === "string" && pitch.trim()) return { ...shared, coreThought: pitch }
      if (work.reflections?.[situationIndex] && ideas.length === 3 && typeof pitch === "object" &&
          pitch?.anchor?.trim() && pitch.idea?.trim() && (pitch.series === null || pitch.series?.trim()))
        return { ...shared, coreThought: pitch.idea, anchor: pitch.anchor, series: pitch.series }
      throw Error("Invalid situation result")
    })
  }).map((d, i) => ({ ...d, key: "c" + (i + 1) }))
  return { id: randomUUID(), mode: "open", input, directions }
}
