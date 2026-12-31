import { commercialContext, commercialProjection, type CommercialContext } from "./commercial"
import { compileBrandVoice } from "../brand-voice"
import { publicBrandPages, type DiscoveryPayload, type SourceCitation } from "./model"
import { normalizeExcerpt } from "./validation"

// A projection of one revision. Never persist a second editable copy of the dossier.
const transient = /(?:[a-z][a-z0-9+.-]*:\/\/|www\.|\b(?:mailto|tel|data):|@|[\p{L}\d-]+\.[\p{L}]{2,}\b|\p{Sc}|\d[\d\s.,]*\s*(?:GEL|USD|EUR|ლარ)|(?:GEL|USD|EUR)\s*\d|(?:\d[\s()+-]*){7,}|\d\s*%)/iu

function label(value: string, limit: number) {
  const text = normalizeExcerpt(value)
  return text && text.length <= limit && !transient.test(text) ? text : undefined
}

function observedDate(value?: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return undefined
  return new Date(value).toISOString().slice(0, 10)
}

/** No SKU, item name, link, amount or stock count is copied into shared context. */
export function catalogGuide(payload: DiscoveryPayload) {
  const map = payload.assortment
  const categories = new Map<string, string>()
  for (const item of map?.rows ?? []) {
    const raw = item.kind === "category" ? item.name : item.category
    const category = raw && label(raw, 72)
    if (category) {
      const key = category.toLocaleLowerCase("ka")
      if (!categories.has(key)) categories.set(key, category)
      if (categories.size >= 12) break
    }
  }
  const coverage = payload.partialCatalog ? "partial" : map?.rows.length ? "observed_only" : "not_observed"
  return {
    coverage, observedOn: observedDate(map?.capturedAt), categories: [...categories.values()],
    identifyBy: ["source_listing", "sku_if_available", "variant", "channel", "location"],
    verifyAtUse: ["price_and_unit", "availability", "specifications", "images", "promotion_period", "delivery_and_returns", "contact_and_hours"],
    requestFromAssistant: ["matching_record", "primary_source", "checked_at", "differences"],
  } as const
}

/** Buyer research retains its cited rows. Never load the entire ledger for a writer. */
export function compactCommercial(payload: DiscoveryPayload): CommercialContext {
  const referenced = new Set(payload.buyerResearch?.decisions.flatMap(d => d.priceIds))
  const rows = payload.prices ?? []
  const selected = referenced.size ? rows.filter(row => referenced.has(row.id)) : []
  const context = commercialProjection(commercialContext({ ...payload, prices: selected }))
  if (context.prices) context.prices.omitted += rows.length - selected.length
  return context
}

/** Internal planning guidance. Only derived text and local source ordinals cross this boundary. */
export function compileBrandKnowledge(payload: DiscoveryPayload) {
  const u = payload.understanding
  if (!u) return undefined
  const pages = publicBrandPages(payload)
  const publicKeys = new Set([...pages].map(page => page.key))
  const answers = payload.ownerResponses ?? []
  const stances = payload.feedback.stances
  const privateText = [
    payload.input.notes,
    ...payload.sources.filter(s => !pages.has(s)).map(s => s.text),
    ...payload.evidence.filter(e => !publicKeys.has(e.sourceKey)).map(e => e.exactExcerpt),
    ...answers.map(a => a.answer),
    ...stances.map(s => s.note ?? ""),
  ].flatMap(text => text.split(/\r?\n/u)).map(normalizeExcerpt).filter(Boolean)
  function stable(value: string, limit = 220) {
    const text = label(value, limit)
    if (!text || privateText.some(note => text === note || (note.length >= 12 && text.includes(note)) ||
      (text.length >= 12 && note.includes(text)))) return undefined
    return text
  }
  const concise = (items: readonly string[], count: number) =>
    items.map(value => stable(value)).filter((text): text is string => !!text).slice(0, count)

  function observation(citation: SourceCitation, kind: "offer" | "distinction" | "audience_signal" | "catalog_operation", value: string) {
    const statement = stable(value)
    const index = payload.sources.findIndex(s => s.key === citation.sourceKey)
    const source = payload.sources[index]
    if (!statement || !source) return []
    const quote = normalizeExcerpt(citation.exactExcerpt)
    if (quote.length < 12 || quote.length > 700) return []
    // During planning the corpus is redacted. Match the citation recorded by discovery.
    if (source.text ? !normalizeExcerpt(source.text).includes(quote) :
      !payload.evidence.some(e => e.sourceKey === source.key && normalizeExcerpt(e.exactExcerpt) === quote)) return []
    const origin = source.key === "correction" ? "owner_amendment" : source.key === "founder" ? "owner_statement" :
      pages.has(source) ? "website" : undefined
    if (!origin) return []
    return [{ kind, statement, origin, sourceOrdinal: index + 1, observedOn: observedDate(source.capturedAt) } as const]
  }

  const voice = compileBrandVoice(u.voice, [...pages])
  // Keep a compact list of lines of business. Make any overflow explicit so
  // a specialist service late in the source is not mistaken for an absence.
  const offers = u.offers.flatMap(o => observation(o, "offer", o.name))
  const offerLimit = 12
  return {
    use: "internal_guidance_only",
    ...(offers.length > offerLimit ? {additionalOfferCount: offers.length - offerLimit} : {}),
    interpretation: {
      name: stable(u.name, 140), summary: stable(u.summary, 500), businessModel: stable(u.businessModel, 500),
      positioning: stable(u.positioning, 400), valueProposition: stable(u.valueProposition, 400),
    },
    observations: [
      ...offers.slice(0, offerLimit),
      ...u.distinctiveSignals.flatMap(s => observation(s, "distinction", s.statement)).slice(0, 3),
      ...u.audienceSignals.flatMap(s => observation(s, "audience_signal", s.statement)).slice(0, 2),
    ],
    constraints: u.constraints.map(v => stable(v, 400)).filter((v): v is string => !!v).slice(0, 8),
    voice: {
      traits: concise(voice.primaryTone, 3), principles: concise(voice.languageRules, 3),
      behaviors: voice.behaviors.flatMap(b => {
        const instruction = stable(b.instruction)
        return instruction ? [{ dimension: b.dimension, instruction }] : []
      }).slice(0, 3),
    },
    buyerHypotheses: payload.hypotheses.flatMap(h => {
      const ownerStance = stances.find(s => s.audienceHypothesisId === h.id)?.stance
      const situation = stable(h.buyingSituation)
      if (!situation || h.lifecycle !== "active" || ownerStance === "disagree") return []
      return [{ situation, assumptions: concise(h.assumptions, 2), ownerStance }]
    }).slice(0, 3),
    ownerSignals: {
      suppliedNotes: !!payload.input.notes, hasScopedAmendment: payload.sources.some(s => s.key === "correction"),
      answeredQuestions: answers.filter(a => a.answer.trim()).length,
    },
    openQuestions: u.openQuestions.flatMap(q => {
      if (answers.some(a => a.answer.trim() && normalizeExcerpt(a.question) === normalizeExcerpt(q.question))) return []
      const question = stable(q.question)
      const decision = stable(q.whyItMatters)
      return question && decision ? [{ question, decision }] : []
    }).slice(0, 3),
    catalog: {
      ...catalogGuide(payload),
      operations: (u.catalogOperations ?? []).flatMap(s => observation(s, "catalog_operation", s.statement)).slice(0, 3),
    },
  } as const
}

export type BrandKnowledge = NonNullable<ReturnType<typeof compileBrandKnowledge>>
