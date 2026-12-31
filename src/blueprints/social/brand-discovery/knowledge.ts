import { commercialContext, commercialProjection, type CommercialContext } from "./commercial"
import { compileBrandVoice } from "../brand-voice"
import { decisionGuideText, publicBrandPages, verifiedDecisionGuides, verifiedExperiences, type DiscoveryPayload, type SourceCitation } from "./model"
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

const catalogKey = (value: string) => normalizeExcerpt(value).toLocaleLowerCase("ka").replace(/[‐‑‒–—―−]/gu, "-")

/** Internal dependency for cache invalidation. Never include the affected prose in a shared document. */
export function catalogDependentText(payload: DiscoveryPayload): string[] {
  const u = payload.understanding
  if (!u || !payload.assortment?.rows.length) return []
  const candidates = [
    u.name, u.summary, u.businessModel, u.positioning, u.valueProposition,
    ...u.offers.map(o => o.name), ...u.distinctiveSignals.map(s => s.statement), ...u.audienceSignals.map(s => s.statement),
    ...u.constraints, ...u.voice.traits, ...u.voice.principles, ...(u.voice.behaviors ?? []).map(b => b.instruction),
    ...u.openQuestions.flatMap(q => [q.question, q.whyItMatters]), ...payload.hypotheses.flatMap(h => [h.buyingSituation, ...h.assumptions]),
    ...catalogGuide(payload).categories, ...(u.catalogOperations ?? []).map(s => s.statement),
    ...(u.decisionGuides ?? []).flatMap(decisionGuideText),
    ...(u.experience ?? []).flatMap(r => [r.person, r.situation, r.before, r.during, r.after, r.alternative]),
  ].filter((line): line is string => !!line).map(normalizeExcerpt)
  // Only compare individual lines against codes actually present in this small
  // reading. Do not serialize or cache the catalogue as part of the dependency.
  const reading = candidates.map(catalogKey).join("\n")
  const matches = new Set<string>()
  for (const row of payload.assortment.rows) {
    if (!row.sku) continue
    const code = catalogKey(row.sku)
    if (code && reading.includes(code)) matches.add(code)
  }
  if (!matches.size) return []
  const codes = [...matches]
  return [...new Set(candidates)].filter(line => {
    const value = catalogKey(line)
    return codes.some(code => {
      for (let at = value.indexOf(code); at !== -1; at = value.indexOf(code, at + 1)) {
        if (!/[\p{L}\p{N}]/u.test(value[at - 1] ?? "") && !/[\p{L}\p{N}]/u.test(value[at + code.length] ?? "")) return true
      }
      return false
    })
  }).sort()
}

/** Internal planning guidance. Only derived text and local source ordinals cross this boundary. */
export function compileBrandKnowledge(payload: DiscoveryPayload) {
  const u = payload.understanding
  if (!u) return undefined
  const pages = publicBrandPages(payload)
  const publicKeys = new Set([...pages].map(page => page.key))
  const answers = payload.ownerResponses ?? []
  const catalogText = new Set(catalogDependentText(payload))
  const catalog = catalogGuide(payload)
  const stances = payload.feedback.stances
  const privateText = [
    payload.input.notes,
    ...payload.sources.filter(s => !pages.has(s)).map(s => s.text),
    ...payload.evidence.filter(e => !publicKeys.has(e.sourceKey)).map(e => e.exactExcerpt),
    ...answers.map(a => a.answer),
    ...stances.map(s => s.note ?? ""),
    ...payload.feedback.founderAudiences.map(a => a.notes ?? ""),
  ].flatMap(text => text.split(/\r?\n/u)).map(normalizeExcerpt).filter(Boolean)
  function stable(value: string, limit = 220) {
    const text = label(value, limit)
    if (!text || catalogText.has(text) || privateText.some(note => text === note || (note.length >= 12 && text.includes(note)) ||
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
    decisionGuides: verifiedDecisionGuides(payload, pages).flatMap(row => {
      const category = stable(row.category, 120), decision = stable(row.decision)
      const criteria = stable(row.criteria, 300), verify = stable(row.verify), limits = stable(row.limits)
      if (!category || !decision || !criteria || !verify || !limits) return []
      const index = payload.sources.findIndex(s => s.key === row.sourceKey)
      return [{ use: row.use, category, decision, criteria, verify, limits,
        sourceOrdinal: index + 1, observedOn: observedDate(payload.sources[index]?.capturedAt) }]
    }),
    // Keep untested reactions separate from source-backed observations. Only
    // same-site anchors survive. No excerpt, source URL or voice trial does.
    experience: verifiedExperiences(payload, pages).flatMap(row => {
      const index = payload.sources.findIndex(s => s.key === row.sourceKey)
      const person = stable(row.person, 140), situation = stable(row.situation, 320)
      const feeling = (value: string | null) => value ? stable(value) ?? null : null
      const before = feeling(row.before), during = feeling(row.during), after = feeling(row.after)
      if (!person || !situation || !(before || during || after)) return []
      return [{ use: row.use, person, situation, before, during, after, alternative: feeling(row.alternative),
        sourceOrdinal: index + 1, observedOn: observedDate(payload.sources[index]?.capturedAt) }]
    }),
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
      ...catalog, categories: catalog.categories.filter(category => !catalogText.has(category)),
      operations: (u.catalogOperations ?? []).flatMap(s => observation(s, "catalog_operation", s.statement)).slice(0, 3),
    },
  } as const
}

export type BrandKnowledge = NonNullable<ReturnType<typeof compileBrandKnowledge>>

// The council gets the analyst's language trial in its role-specific input.
// Use only the verified projections in brandKnowledge for advice, reactions and catalog
// operations. Sending a second raw copy would bypass redaction and duplicate them.
export function strategyBrand(payload: DiscoveryPayload) {
  if (!payload.understanding) return null
  const brand = { ...payload.understanding }
  delete brand.decisionGuides
  delete brand.experience
  delete brand.catalogOperations
  return brand
}
