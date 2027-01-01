import { indexCapturedSpecifications } from "../team/captured-specifications"
import { canContinueWithoutSite } from "./source-notes"
import { analyzeBuyerDecisions } from "./buyer-coverage"
import { capturePrices, makeBuyerInput } from "../../blueprints/social/brand-discovery/commercial"
import { groundSwitchPrices, mergeSwitchPrices, PRICE_SWITCH_PROMPT, PRICE_SWITCH_SCHEMA, validateSwitchPrices, type SwitchPrices } from "../../blueprints/social/brand-discovery/price-switch"
import { catalogDependentText, catalogGuide, compactCommercial, compileBrandKnowledge } from "../../blueprints/social/brand-discovery/knowledge"
import { buildAssortment } from "../../blueprints/social/brand-discovery/assortment"
import type { AudienceHypothesis, AudienceCommunicationProfile, CommunicationEnvelope } from "../../blueprints/social/audience"
import { resolveAudienceLandscape } from "../../blueprints/social/audience-resolution"
import { decisionGuideText, publicBrandPages, verifiedDecisionGuides, type BrandUnderstanding, type DiscoverySession, type DiscoveryPayload, type DiscoverySource } from "../../blueprints/social/brand-discovery/model"
import type { AudienceHypothesisModelOutput } from "../../blueprints/social/brand-discovery/audience-contract"
import type { AudienceCommunicationProfileModelOutput } from "../../blueprints/social/brand-discovery/communication-profile-contract"
import type { CommunicationEnvelopeModelOutput } from "../../blueprints/social/brand-discovery/communication-envelope-contract"
import { AUDIENCE_HYPOTHESIS_SYSTEM_PROMPT } from "../../blueprints/social/brand-discovery/prompts/audience"
import { AUDIENCE_COMMUNICATION_PROFILE_SYSTEM_PROMPT } from "../../blueprints/social/brand-discovery/prompts/communication-profile"
import { COMMUNICATION_ENVELOPE_SYSTEM_PROMPT } from "../../blueprints/social/brand-discovery/prompts/communication-envelope"
import { BUSINESS_UNDERSTANDING_PROMPT } from "../../blueprints/social/brand-discovery/prompts/understanding"
import { AUDIENCE_HYPOTHESIS_OUTPUT_SCHEMA, AUDIENCE_COMMUNICATION_PROFILE_OUTPUT_SCHEMA, COMMUNICATION_ENVELOPE_OUTPUT_SCHEMA, BUSINESS_UNDERSTANDING_SCHEMA } from "../../blueprints/social/brand-discovery/schemas"
import { normalizeExcerpt, anchorUnderstandingCitations, validateReferences, validateUnderstanding } from "../../blueprints/social/brand-discovery/validation"
import type { BrandReasoner } from "../../infrastructure/models/brand-reasoning"
import type { WebsiteCorpusPage } from "../../infrastructure/web/brand-model-extraction"
import type { BrandId, IsoDateTime } from "../../core/domain"
import { compileBrandVoice } from "../../blueprints/social/brand-voice"

export type DiscoveryAdvanceDependencies = {
  present?: (payload: DiscoveryPayload, revision: number, at: string) => Promise<import("../../blueprints/social/brand-discovery/presentation").PresentationDocument>
  market?: (payload: DiscoveryPayload, at: string)=>Promise<import("../../blueprints/social/brand-discovery/markets").MarketReview | null>
  correction?: DiscoverySource | null; reason: BrandReasoner; researchDecisions?: boolean; capture: (url: string) => Promise<readonly WebsiteCorpusPage[]>; now?: () => string }

export function compileBusinessContext(payload: DiscoveryPayload) {
  const u = payload.understanding
  if (!u) throw new Error("Business understanding required")
  const { categories } = catalogGuide(payload)
  return {
    ...(categories.length ? { observedCatalogCategories: categories } : {}),
    ...compactCommercial(payload),
    locale: "ka", contentLanguage: payload.input.language,
    business: { name: u.name, description: u.summary, businessModel: u.businessModel },
    offers: u.offers.map(({ name, description }) => ({ name, description })),
    positioning: { corePosition: u.positioning, valuePropositions: [u.valueProposition], differentiators: u.distinctiveSignals.map((signal) => signal.statement) },
    voice: compileBrandVoice(u.voice, payload.sources),
    evidenceSummary: payload.evidence.map(({ key, statement }) => ({ evidenceKey: key, statement, strength: "medium" })),
    ...(payload.paidResearch?.status==="ready" ? {channelAssessments:payload.paidResearch.reports} : {}),
    existingAudienceSignals: u.audienceSignals.map((signal) => ({ statement: signal.statement, evidenceKey: payload.evidence.find((e) => e.statement === signal.statement)?.key })),
    constraints: u.constraints,
  }
}

export function compileLandscapeContext(payload: DiscoveryPayload) {
  const business = compileBusinessContext(payload)
  const audiences = payload.landscape?.entries.filter((entry) => entry.influence !== "none").map((entry, index) => {
    const base = { audienceKey: `a${index + 1}`, source: entry.source, influence: entry.influence, name: entry.audience.name, relevantOffers: entry.audience.relevantOffers ?? [] }
    return entry.source === "operator"
      ? { ...base, buyingSituation: entry.audience.buyingSituation, currentNeed: entry.audience.currentNeed, decisionStage: entry.audience.decisionStage, mainQuestions: entry.audience.mainQuestions, likelyBarriers: entry.audience.likelyBarriers, founderStance: entry.founderStance, founderNote: payload.feedback.stances.find((s) => s.audienceHypothesisId === entry.audience.id)?.note ?? null }
      : { ...base, buyingSituation: entry.audience.description, founderStance: null, founderNote: entry.audience.notes ?? null }
  }) ?? []
  return { ...business, brandKnowledge: compileBrandKnowledge(payload), brandVoice: business.voice, audiences, eligibleProof: [] }
}

export async function advanceDiscovery(session: DiscoverySession, deps: DiscoveryAdvanceDependencies): Promise<{ payload: DiscoveryPayload; step: DiscoverySession["step"] }> {
  const p = structuredClone(session.payload)
  const now = (deps.now?.() ?? new Date().toISOString()) as IsoDateTime
  // Recomputed research invalidates its old reading. Keep a completed document
  // immutable on replay and never regenerate it on read or confirmation.
  if (session.step !== "goals" && session.step !== "ready") delete p.presentation
  const brandId = (session.brandId ?? `brand:${session.id}`) as BrandId
  const prefix = `${session.id}:${session.revision}`
  if (session.step === "sources") {
    p.sources = []
    delete p.assortment
    delete p.partialCatalog
    delete p.marketReview
    delete p.prices
    delete p.buyerResearch
    p.sourceWarnings = []
    if (p.input.website) {
      try {
        const pages = await deps.capture(p.input.website)
        const prices = capturePrices(pages, now)
        if (prices.length) p.prices = prices
        const source = pages.find(page => page.priceSwitch)?.priceSwitch
        // One short reading of the prices behind a plan switch. The displayed
        // price is already saved, so a failed reading costs no discovery.
        if (source && prices.length) p.prices = await deps.reason<SwitchPrices>({
          step: "price_switch", version: "price-switch-v1", prompt: PRICE_SWITCH_PROMPT, schema: PRICE_SWITCH_SCHEMA,
          input: { options: source.options, displayed: prices.map(({ name, amount, currency }) => ({ name, amount, currency })), excerpt: source.excerpt },
          ground: value => groundSwitchPrices(value as SwitchPrices, source),
          validate: value => validateSwitchPrices(value as SwitchPrices, source, prices),
        }).then(found => mergeSwitchPrices(prices, found, source), () => prices)
        const assortment = buildAssortment(pages)
        if (assortment.rows.length) p.assortment = { ...assortment, capturedAt: now }
        if (pages.some(page => page.partialCatalog)) {
          p.partialCatalog = true
          p.sourceWarnings.push("კატალოგის ყველა გვერდის წაკითხვა ვერ მოხერხდა. ასორტიმენტი მხოლოდ ხელმისაწვდომ ჩანაწერებს მოიცავს.")
        }
        p.sources = pages.filter(page => !page.catalogOnly).map((page, i) => ({ key: `s${i + 1}`, url: page.url, title: page.title ?? new URL(page.url).hostname, text: page.text, capturedAt: now }))
        indexCapturedSpecifications(p)
      } catch {
        if (!canContinueWithoutSite(p.input.notes)) throw new Error("SOURCE_UNAVAILABLE")
        p.sourceWarnings.push("ვებსაიტი ვერ წავიკითხეთ. ანალიზი თქვენ მიერ მოწოდებულ ინფორმაციას ეყრდნობა.")
      }
    }
    if (p.input.notes) p.sources.push({ key: "founder", url: null, title: "თქვენი ინფორმაცია", text: p.input.notes, capturedAt: now })
    if (deps.correction) p.sources.push(deps.correction)
    if (!p.sources.length) throw new Error("SOURCE_UNAVAILABLE")
    return { payload: p, step: "understanding" }
  }
  if (session.step === "understanding") {
    delete p.buyerResearch
    const { categories, ...guide } = catalogGuide(p)
    const websiteCoverage = !p.input.website ? "not_supplied" : p.sources.some(s => s.url) ? "observed_pages" :
      p.assortment?.rows.length ? "listings_only" : "unavailable"
    const pages = publicBrandPages(p)
    const proposal = await deps.reason<BrandUnderstanding>({ step: "understanding", version: "business-understanding-v9", prompt: BUSINESS_UNDERSTANDING_PROMPT,
      input: {
        locale: "ka", contentLanguage: p.input.language, asOf: now.slice(0, 10), websiteCoverage, sources: p.sources,
        catalogGuide: guide, ...(categories.length ? { observedCatalogCategories: categories } : {}),
      }, schema: BUSINESS_UNDERSTANDING_SCHEMA,
      validate: (value) => validateUnderstanding(anchorUnderstandingCitations(value as BrandUnderstanding, p.sources), p.sources, pages) })
    p.understanding = anchorUnderstandingCitations(proposal, p.sources)
    const u = p.understanding
    // A source verifies the situation only. Neither a feeling nor a proposed
    // social line may introduce a public claim or an approved voice example.
    for (const row of u.experience ?? []) row.use = "hypothesis_only"
    // Keep identifiers in the source ledger. A product-specific operation
    // should not reappear in a later author's evidence or shared briefing.
    const specific = new Set(catalogDependentText(p))
    if (specific.size && u.catalogOperations)
      u.catalogOperations = u.catalogOperations.filter(row => !specific.has(normalizeExcerpt(row.statement)))
    if (u.decisionGuides)
      u.decisionGuides = verifiedDecisionGuides(p, pages).filter(row =>
        decisionGuideText(row).every(value => !specific.has(normalizeExcerpt(value))))
    const signals = [
      ...u.offers.map((offer) => ({ statement: `${offer.name}: ${offer.description}`, sourceKey: offer.sourceKey, exactExcerpt: offer.exactExcerpt })),
      ...u.distinctiveSignals, ...u.audienceSignals,
      ...u.voice.examples.map((citation) => ({ ...citation, statement: citation.exactExcerpt })),
      ...(u.catalogOperations ?? []),
    ]
    p.evidence = signals.map((signal, i) => ({ ...signal, key: `e${i + 1}`, id: `evidence:discovery:${prefix}:${i + 1}` }))
    return { payload: p, step: "audiences" }
  }
  if (session.step === "audiences") {
    delete p.buyerResearch
    if(deps.market && p.marketReview === undefined){
      // Re-enter only this stage with the completed comparison. A failed
      // audience contract must not repeat a paid web lookup on retry.
      p.marketReview=await deps.market(p,now)
      if(!p.marketReview || !p.marketReview.local.length && !p.marketReview.international.length)
        p.sourceWarnings.push("შესადარებელი შეთავაზებები ვერ გადავამოწმეთ. კვლევა ბრენდის არსებული წყაროებით გრძელდება.")
      return {payload:p,step:"audiences"}
    }
    const context = {...compileBusinessContext(p),...(p.marketReview ? {marketReview:p.marketReview}:{})}
    const proposal = await deps.reason<AudienceHypothesisModelOutput>({ step: "audiences", version: "audience-hypothesis-v2", prompt: AUDIENCE_HYPOTHESIS_SYSTEM_PROMPT+(p.paidResearch?" Use channelAssessments to scrutinize audience hypotheses. Treat conclusions as interpretations. Only connected accounts with explicit evidence support observations about actual social audiences. Unconnected networks are counterfactual assessments. Never equate product inventory with followers.":""), input: context, schema: AUDIENCE_HYPOTHESIS_OUTPUT_SCHEMA,
      validate: (value) => {
        const output = value as AudienceHypothesisModelOutput
        const errors = output.segments.length < 1 || output.segments.length > 5 ? ["Return 1–5 materially distinct segments"] : []
        const names = output.segments.map((s) => s.name.trim().toLocaleLowerCase())
        if (new Set(names).size !== names.length) errors.push("Duplicate segment names")
        for (const s of output.segments) {
          errors.push(...validateReferences(s.evidenceKeys, p.evidence.map((e) => e.key), "evidence"), ...validateReferences(s.relevantOffers, context.offers.map((o) => o.name), "offers"))
          if (!s.evidenceKeys.length && (s.confidenceBand !== "tentative" || !s.assumptions.length)) errors.push("Unsupported audiences must be tentative with explicit assumptions")
          if (s.confidenceBand === "strong" && !s.evidenceKeys.some((key) => p.understanding!.audienceSignals.some((signal) => signal.statement === p.evidence.find((e) => e.key === key)?.statement))) errors.push("Strong audience confidence requires direct audience evidence, not merely an offer")
        }
        return errors
      } })
    p.hypotheses = proposal.segments.map(({ evidenceKeys, ...segment }, i) => ({ ...segment, id: `audience:${prefix}:${i + 1}` as AudienceHypothesis["id"], brandId, evidenceIds: evidenceKeys.map((key) => p.evidence.find((e) => e.key === key)!.id as AudienceHypothesis["evidenceIds"][number]), lifecycle: "active", createdAt: now, updatedAt: now } as AudienceHypothesis))
    p.feedback = { ...p.feedback, stances: [], selectedGoalIds: null }
    return { payload: p, step: "profiles" }
  }
  if (session.step === "profiles") {
    p.landscape = resolveAudienceLandscape({ brandId, hypotheses: p.hypotheses, founderStances: p.feedback.stances, founderProvidedAudiences: p.feedback.founderAudiences, previousVersion: session.revision - 1 }, now)
    const context = compileLandscapeContext(p)
    // A separate durable checkpoint within the existing profiles lease. A retry of
    // communication profiles must not repeat a successful buyer analysis.
    if (deps.researchDecisions && !p.buyerResearch) {
      const {experience, decisionGuides} = context.brandKnowledge ?? {}
      const input = {
        ...makeBuyerInput(p, context.audiences),
        ...(experience?.length ? {experience} : {}),
        ...(decisionGuides?.length ? {decisionGuides} : {}),
        ...(p.paidResearch?.status==="ready" ? {channelAssessments:p.paidResearch.reports} : {}),
        ...(p.marketReview ? {marketReview:p.marketReview} : {}),
      }
      p.buyerResearch = await analyzeBuyerDecisions(deps.reason,input)
      return { payload: p, step: "profiles" }
    }
    const proposal = await deps.reason<AudienceCommunicationProfileModelOutput>({ step: "profiles", version: "communication-profile-v1", prompt: AUDIENCE_COMMUNICATION_PROFILE_SYSTEM_PROMPT, input: context, schema: AUDIENCE_COMMUNICATION_PROFILE_OUTPUT_SCHEMA,
      validate: (value) => {
        const profiles = (value as AudienceCommunicationProfileModelOutput).profiles
        return [...validateReferences(profiles.map((profile) => profile.audienceKey), context.audiences.map((a) => a.audienceKey), "audiences"), ...(profiles.length === context.audiences.length ? [] : ["Return one profile for every requested audience"])]
      } })
    p.profiles = proposal.profiles.map(({ audienceKey, ...profile }, i) => {
      const entry = p.landscape!.entries.filter((e) => e.influence !== "none")[context.audiences.findIndex((a) => a.audienceKey === audienceKey)]!
      return { ...profile, id: `profile:${prefix}:${i + 1}`, brandId, audience: { source: entry.source, id: entry.audience.id }, landscapeVersion: session.revision, generatedAt: now } as AudienceCommunicationProfile
    })
    return { payload: p, step: "envelope" }
  }
  if (session.step === "envelope") {
    const context = compileLandscapeContext(p)
    const entries = p.landscape!.entries.filter((e) => e.influence !== "none")
    const profiles = p.profiles.map(({ audience, id: _id, brandId: _brandId, landscapeVersion: _version, generatedAt: _time, ...profile }) => {
      void _id; void _brandId; void _version; void _time
      const i = entries.findIndex((entry) => entry.audience.id === audience.id)
      return { ...profile, audienceKey: context.audiences[i]!.audienceKey, influence: entries[i]!.influence, founderStance: context.audiences[i]!.founderStance ?? null, founderNote: context.audiences[i]!.founderNote }
    })
    const proposal = await deps.reason<CommunicationEnvelopeModelOutput>({ step: "envelope", version: "communication-envelope-v2", prompt: COMMUNICATION_ENVELOPE_SYSTEM_PROMPT, input: { ...context, profiles }, schema: COMMUNICATION_ENVELOPE_OUTPUT_SCHEMA })
    p.envelope = { ...proposal.envelope, id: `envelope:${prefix}` as CommunicationEnvelope["id"], brandId, landscapeVersion: session.revision, profileIds: p.profiles.map((profile) => profile.id), generatedAt: now } as CommunicationEnvelope
    p.goals = []; p.feedback.selectedGoalIds = []
    // Use the existing final lease for presentation. No goal or strategy is
    // chosen here. The short study never supplies this paid dependency.
    return { payload: p, step: deps.present ? "goals" : "ready" }
  }
  if (session.step === "goals" && deps.present && !p.presentation && p.envelope && p.understanding) {
    p.presentation = await deps.present(p, session.revision, now)
  }
  return { payload: p, step: "ready" }
}
