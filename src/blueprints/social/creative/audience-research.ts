import { compactCommercial } from "../brand-discovery/knowledge"
import { projectAssortment } from "../brand-discovery/assortment"
import type { BrandDossier } from "../brand-discovery/model"
import type { JsonSchema } from "../brand-discovery/schemas"
import { normalizeExcerpt } from "../brand-discovery/validation"
import { regularFeedPilot } from "../regular-feed"

/** The only shared inputs to audience research and creative exploration. */
export function businessObservations(basis: BrandDossier) {
  const { understanding, assortment } = basis.payload
  if (!understanding) throw Error("Brand discovery is required for creative exploration")
  const catalog=assortment?.rows.length ? projectAssortment(assortment,6000) : undefined
  return {
    business: understanding.summary,
    ...compactCommercial(basis.payload),
    ...(catalog ? { assortment: {...catalog,groups:[],omittedNames:catalog.observedItems} } : {}),
    offers: understanding.offers.map(({ name, description }) => ({ name, description })),
    observations: [...new Set([...understanding.distinctiveSignals, ...understanding.audienceSignals].map(signal => signal.statement))],
  }
}

const roles = ["user", "chooser", "payer", "influencer", "other"] as const
export type AudienceSituation = {
  name: string
  roles: (typeof roles)[number][]
  kind: "direct" | "latent"
  moment: string
  buyerDesire: string
}
/** Only the copied observation is source material. All interpretations remain hypotheses. */
export type AudienceResearch = {
  situations: (AudienceSituation & { basis: string })[]
}

/** References are for the research audit only. Exclude labels, rankings and other metadata. */
export function describeSituation({ name, roles, kind, moment, buyerDesire }: AudienceSituation): AudienceSituation {
  return { name, roles: [...roles], kind, moment, buyerDesire }
}

const readerSituations = `Study the supplied business observations independently. Who could care about this world even without a purchase in mind? Consider customers and people around them in their own right. Explore daily work, relationships, interests and moments they would recognise or share. Explain what could hold each person's attention. A buyer's decision can be one such moment.
If buyerResearch is supplied, use it as hypotheses only. Do not assume that attention implies demand, that every reader influences a sale, or that observed offers establish what people do.
Name the person by their circumstances. In moment describe a concrete occasion. In buyerDesire describe what matters to this person then, even when they have no buying role. In that case use roles ["other"] and kind "latent". Keep direct and latent buying situations when supported. A product label or demographic alone is insufficient.`

const buyingSituations = `Study the supplied business observations independently. Infer distinct buying situations from the offers and the breadth of the observed assortment.
If buyerResearch is supplied, treat it as hypotheses. Explore the underlying need before a commitment to buy, including substitutes, hesitation or doing nothing. Retain independent and unexpected situations. Hypotheses and prices are not new evidence for the basis field.
Consider who uses the offering, who chooses, who pays and who else affects that decision. These roles may coincide or belong to different people. Look beyond direct buyers for plausible latent audiences whose need may not yet be expressed as a purchase.
Name the person by their circumstances. Describe the concrete moment that makes a decision relevant and what the buyer wants to achieve for whom at that moment. A product label or demographic alone does not describe a situation.`

export const AUDIENCE_RESEARCH_PROMPT = `${regularFeedPilot ? readerSituations : buyingSituations}
In basis copy one relevant offer name, complete observation, listed name or category exactly in its original language. A listing does not establish availability, demand or customer behavior. Treat each situation as a hypothesis. Omit unsupported or repetitive situations. Return an empty list if none are defensible.
Describe people and circumstances only. Leave out recommendations.`

const text = (maxLength: number) => ({ type: "string", minLength: 1, maxLength })
const fields = {
  name: text(140),
  roles: { type: "array", minItems: 1, maxItems: roles.length, items: { type: "string", enum: roles } },
  kind: { type: "string", enum: ["direct", "latent"] },
  moment: text(320), buyerDesire: text(320), basis: text(500),
}
export const AUDIENCE_RESEARCH_SCHEMA: JsonSchema = {
  type: "object", additionalProperties: false, required: ["situations"], properties: {
    // Explicit minimum opts out of the generic 30-item cap. The transport bounds total output.
    situations: { type: "array", minItems: 0, items: {
      type: "object", additionalProperties: false, properties: fields, required: Object.keys(fields),
    } },
  },
}

export function validateAudienceResearch(value: AudienceResearch, input: ReturnType<typeof businessObservations>) {
  const observed = new Set([
    ...input.offers.map(o => o.name), ...input.observations,
    ...(input.assortment?.categories ?? []),
  ].map(normalizeExcerpt))
  const seen = new Set<string>()
  const errors: string[] = []
  value.situations.forEach((s, i) => {
    if (!observed.has(normalizeExcerpt(s.basis))) errors.push(`situations[${i}]: copy a supplied observation or name verbatim`)
    if (new Set(s.roles).size !== s.roles.length) errors.push(`situations[${i}]: duplicate roles`)
    if (normalizeExcerpt(s.moment) === normalizeExcerpt(s.buyerDesire)) errors.push(`situations[${i}]: distinguish the moment from the buyer's desired outcome`)
    const key = JSON.stringify([s.name, s.moment, s.buyerDesire].map(normalizeExcerpt))
    if (seen.has(key)) errors.push(`situations[${i}]: duplicate buying situation`)
    seen.add(key)
  })
  return errors
}
