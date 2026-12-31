import type { BuyerResearch, PriceRecord } from "./commercial"
import type { AudienceHypothesis, AudienceLandscape, AudienceCommunicationProfile, CommunicationEnvelope, FounderAudienceStance, FounderProvidedAudience } from "../audience"
import type { AssortmentMap } from "./assortment"
import type { VoiceBehavior } from "../brand-voice"
import { comparable, copiedRemarks, normalizeExcerpt, sensitive } from "./validation"
import { publicSourceUrl } from "./public-source-url"

export type DiscoverySource = {
  key: string; url: string | null; title: string; text: string; capturedAt: string
  /** Exact public quotations checked before a private planning snapshot drops page text. */
  styleReferences?: string[]
  /** Situation citations only. Never add them to the public claims ledger. */
  experienceReferences?: string[]
  /** The source anchors a choice, not a public technical claim. */
  decisionReferences?: string[]
}
export type SourceCitation = { sourceKey: string; exactExcerpt: string }
export type GroundedSignal = SourceCitation & { statement: string }
/** The source supports the situation. Reactions are internal hypotheses only. */
export type ExperienceHypothesis = SourceCitation & {
  /** Assigned by discovery after validation. */
  use?: "hypothesis_only"
  person: string; situation: string
  before: string | null; during: string | null; after: string | null; alternative: string | null
}
/** A repeatable way to examine a choice. The cited passage anchors the
 * reasoning, while individual offers still require their own lookup. */
export type DecisionGuide = SourceCitation & {
  use?: "decision_support_only"
  category: string; decision: string; criteria: string; verify: string; limits: string
}

export function decisionGuideText(row: DecisionGuide) {
  return [row.category, row.decision, row.criteria, row.verify, row.limits]
}
export type BrandUnderstanding = {
  name: string
  summary: string
  businessModel: string
  positioning: string
  valueProposition: string
  offers: (SourceCitation & { name: string; description: string })[]
  /** Optional for dossiers captured before business-understanding-v7. */
  catalogOperations?: GroundedSignal[]
  /** Absent before business-understanding-v9. */
  decisionGuides?: DecisionGuide[]
  distinctiveSignals: GroundedSignal[]
  audienceSignals: GroundedSignal[]
  /** These fields are absent in dossiers predating business-understanding-v8. */
  experience?: ExperienceHypothesis[]
  proposedVoice?: { manner: string; sample: string; transfer: string } | null
  voice: { traits: string[]; principles: string[]; examples: SourceCitation[]; behaviors?: VoiceBehavior[] }
  constraints: string[]
  openQuestions: { question: string; whyItMatters: string }[]
}
/** For tasks that need the business description without derived advice, experimental voice or possible reactions. */
export function observedUnderstanding(value: BrandUnderstanding | null) {
  if (!value) return null
  const { decisionGuides, experience, proposedVoice, ...observed } = value
  void decisionGuides
  void experience
  void proposedVoice
  return observed
}
export type BrandGoal = {
  id: string
  title: string
  desiredChange: string
  rationale: string
  audienceIds: string[]
  progressSignals: string[]
}
export type GoalProposal = Omit<BrandGoal, "id" | "audienceIds"> & { audienceKeys: string[] }
export type DiscoveryEvidence = { id: string; key: string; statement: string; sourceKey: string; exactExcerpt: string }
export type DiscoveryInput = { website: string; notes: string; language: "ka" | "en" }
export type DiscoveryFeedback = {
  stances: FounderAudienceStance[]
  founderAudiences: FounderProvidedAudience[]
  selectedGoalIds: string[] | null
}
export const DISCOVERY_STEPS = ["sources", "understanding", "audiences", "profiles", "envelope", "goals", "ready"] as const
export type DiscoveryStep = typeof DISCOVERY_STEPS[number]
export type DiscoveryPayload = {
  input: DiscoveryInput
  paidResearch?: import('../strategy/channel-study').ChannelStudy
  // Private, one-revision candidates only. Never expose them as live reports.
  researchMemo?: {
    marketKey?: string
    channels?: Partial<Record<import("../strategy/channel-study").Network, string>>
    previous?: { market: import("./markets").MarketReview; reports: import("../strategy/channel-study").ChannelReport[] }
  }
  presentation?: import("./presentation").PresentationDocument
  ownerResponses?: { question: string; answer: string }[]
  sources: DiscoverySource[]
  sourceWarnings: string[]
  assortment?: AssortmentMap
  partialCatalog?: boolean
  prices?: PriceRecord[]
  buyerResearch?: BuyerResearch
  marketReview?: import("./markets").MarketReview | null
  understanding: BrandUnderstanding | null
  evidence: DiscoveryEvidence[]
  hypotheses: AudienceHypothesis[]
  feedback: DiscoveryFeedback
  landscape: AudienceLandscape | null
  profiles: AudienceCommunicationProfile[]
  envelope: CommunicationEnvelope | null
  goals: BrandGoal[]
}
export type DiscoverySession = {
  id: string
  ownerId: string
  brandId: string | null
  revision: number
  status: "draft" | "queued" | "running" | "ready" | "failed" | "confirmed"
  step: DiscoveryStep
  payload: DiscoveryPayload
  error: string | null
  updatedAt: string
  leaseUntil: string | null
}
export type BrandDossier = { sessionId: string; revision: number; confirmedAt: string; payload: DiscoveryPayload }

/** Keep the full source corpus on the server; the report includes verified excerpts. */
export function publicDiscoveryPayload(payload: DiscoveryPayload): DiscoveryPayload {
  const { prices, assortment, paidResearch, researchMemo, ...visible } = payload
  void assortment
  void researchMemo
  void paidResearch // The account fingerprint is internal. The cabinet exposes only safe, current reports.
  // Keep price excerpts and raw source links private, just like page text.
  void prices
  if (visible.understanding) {
    visible.understanding = { ...visible.understanding }
    delete visible.understanding.proposedVoice
    const pages = publicBrandPages(payload)
    if (visible.understanding.experience)
      visible.understanding.experience = verifiedExperiences(payload, pages)
    if (visible.understanding.decisionGuides)
      visible.understanding.decisionGuides = verifiedDecisionGuides(payload, pages)
  }
  return { ...visible, sources: payload.sources.map(({ key, url, title, capturedAt }) => ({ key, url, title, capturedAt, text: "" })) }
}

/** Public style references must come from the captured brand site. */
export function publicBrandPages(payload: DiscoveryPayload) {
  const website = payload.input.website.trim()
  const site = publicSourceUrl(website && !website.includes("://") ? "https://"+website : website)
  const host = (url: string) => new URL(url).hostname.replace(/^www\./u, "")
  const pages = new Set<DiscoverySource>()
  if (!site) return pages
  const domain = host(site)
  for (const page of payload.sources) {
    const href = publicSourceUrl(page.url)
    if (href && host(href) === domain && !/^(?:owner|founder|correction|notes?|private)$/iu.test(page.key)) pages.add(page)
  }
  return pages
}

function privateLines(payload: DiscoveryPayload, pages: ReadonlySet<DiscoverySource>) {
  return [
    payload.input.notes, ...payload.sources.filter(s => !pages.has(s)).map(s => s.text),
    ...(payload.ownerResponses ?? []).map(r => r.answer), ...payload.feedback.stances.map(s => s.note),
    ...payload.feedback.founderAudiences.map(a => a.notes),
  ]
}

function verifiedAnchor(payload: DiscoveryPayload, pages: ReadonlySet<DiscoverySource>, row: SourceCitation,
  references: "decisionReferences" | "experienceReferences") {
  const source = payload.sources.find(s => s.key === row.sourceKey)
  if (!source || !pages.has(source)) return false
  const quote = normalizeExcerpt(row.exactExcerpt)
  return quote.length >= 12 && quote.length <= 700 && (source.text
    ? normalizeExcerpt(source.text).includes(quote)
    : source[references]?.includes(quote) === true)
}

// Keep category names such as 3D printing, but omit prices, standalone
// figures and attached measurement units from reusable decision guidance.
const numericDetail = /\p{Sc}|(?:^|[^\p{L}\p{N}])\d+(?:[მკ]?ლ|ლიტრ\p{L}*|კგ|გ|მმ|სმ|მ|კვტ|ვტ|სთ|წთ|ml|l|kg|g|mm|cm|m|kw|w|v|ah|gel|usd|eur|ლარ\p{L}*)?(?![\p{L}\p{N}])/iu

/** A guide is indivisible. Dropping a qualifier could turn a conditional
 * comparison into a promise. Never project copied notes or per-item values. */
export function verifiedDecisionGuides(payload: DiscoveryPayload, pages: ReadonlySet<DiscoverySource>) {
  const rows = payload.understanding?.decisionGuides
  if (!rows?.length) return []
  const copied = new Set(copiedRemarks(privateLines(payload, pages), rows.flatMap(decisionGuideText)))
  return rows.flatMap(row => {
    if (!verifiedAnchor(payload, pages, row, "decisionReferences")) return []
    const quote = comparable(row.exactExcerpt)
    if (decisionGuideText(row).some(value => {
      const line = comparable(value)
      return !line || line.includes(quote) || copied.has(line) || sensitive.test(line) || numericDetail.test(line)
    })) return []
    const { category, decision, criteria, verify, limits, sourceKey, exactExcerpt } = row
    return [{ use: "decision_support_only" as const, category, decision, criteria, verify, limits, sourceKey, exactExcerpt }]
  }).slice(0, 3)
}

/** Verify public anchors and remove copied private lines before the source text disappears. */
export function verifiedExperiences(payload: DiscoveryPayload, pages: ReadonlySet<DiscoverySource>) {
  const rows = payload.understanding?.experience
  if (!rows?.length) return []
  const fields = rows.flatMap(r => [r.person, r.situation, r.before, r.during, r.after, r.alternative])
    .filter((value): value is string => !!value)
  const copied = new Set(copiedRemarks(privateLines(payload, pages), fields))
  return rows.flatMap(row => {
    if (!verifiedAnchor(payload, pages, row, "experienceReferences")) return []
    const quote = normalizeExcerpt(row.exactExcerpt)
    const derived = (value: string | null) => {
      if (!value) return null
      const line = comparable(value)
      if (!line || line.includes(comparable(quote)) || copied.has(line)) return null
      return value
    }
    const before = derived(row.before), during = derived(row.during), after = derived(row.after)
    if (!derived(row.person) || !derived(row.situation) || !(before || during || after)) return []
    return [{ ...row, use: "hypothesis_only" as const, before, during, after, alternative: derived(row.alternative) }]
  }).slice(0, 2)
}

/** Weekly jobs must retain the normalized amounts referenced by buyer research,
 * while leaving raw source excerpts behind in the confirmed dossier. */
export function planningDiscoveryPayload(payload: DiscoveryPayload): DiscoveryPayload {
  const snapshot = publicDiscoveryPayload(payload)
  if (payload.assortment) snapshot.assortment=payload.assortment
  delete snapshot.presentation
  // Save only the citations that survived verification against the actual same-brand page.
  // Never restore the source corpus or give any quotation authority as factual proof.
  if (payload.understanding) {
    const { voice } = payload.understanding
    const citations = [...voice.examples, ...(voice.behaviors ?? [])]
    const pages = publicBrandPages(payload)
    const experience = snapshot.understanding?.experience ?? []
    const guides = snapshot.understanding?.decisionGuides ?? []
    for (const [i, page] of payload.sources.entries()) {
      if (!pages.has(page)) continue
      const text = normalizeExcerpt(page.text)
      const quotes = (rows: SourceCitation[]) => rows.filter(c => c.sourceKey === page.key).map(c => normalizeExcerpt(c.exactExcerpt))
      const style = quotes(citations).filter(q => q.length >= 12 && q.length <= 700 && (text ? text.includes(q) : page.styleReferences?.includes(q)))
      const situations = quotes(experience)
      const choices = quotes(guides)
      if (choices.length) snapshot.sources[i]!.decisionReferences = [...new Set(choices)]
      if (style.length) snapshot.sources[i]!.styleReferences = [...new Set(style)]
      if (situations.length) snapshot.sources[i]!.experienceReferences = [...new Set(situations)]
    }
  }
  if (payload.prices?.length) snapshot.prices = payload.prices.map(({ id, name, sku, amount, currency, kind, capturedAt }) =>
    ({ id, name, ...(sku ? { sku } : {}), amount, currency, kind, capturedAt, evidence: "", url: "" }))
  return snapshot
}

export function emptyDiscovery(input: DiscoveryInput): DiscoveryPayload {
  return { input, sources: [], sourceWarnings: [], understanding: null, evidence: [], hypotheses: [], feedback: { stances: [], founderAudiences: [], selectedGoalIds: null }, landscape: null, profiles: [], envelope: null, goals: [] }
}

export function splitListLines(value: string): string[] {
  return [...new Set(value.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean))]
}

export function parseDiscoveryInput(value: unknown): DiscoveryInput {
  if (!value || typeof value !== "object") throw new Error("მიუთითეთ ვებსაიტი ან აღწერეთ ბიზნესი.")
  const raw = value as Record<string, unknown>
  if (typeof raw.website !== "string" || typeof raw.notes !== "string" || !["ka", "en"].includes(String(raw.language))) throw new Error("შეამოწმეთ ბიზნესის ინფორმაცია და ენა.")
  const input = { website: raw.website.trim(), notes: raw.notes.trim(), language: raw.language as "ka" | "en" }
  if (input.website.length > 500 || input.notes.length > 8000) throw new Error("ვებსაიტის მისამართი მაქსიმუმ 500, აღწერა კი 8000 სიმბოლო უნდა იყოს.")
  if (!input.website && input.notes.length < 40) throw new Error("აღწერეთ რას აკეთებთ, რას სთავაზობთ მომხმარებელს და რა გამოგარჩევთ — სულ მცირე 40 სიმბოლოთი.")
  return input
}
