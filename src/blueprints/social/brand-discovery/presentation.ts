import { companyLabel, marketTitle } from "./market-position"
import { coverageNames, depthNames } from "./market-depth"
import { positionLabels } from "./markets"
import { publicSourceUrl } from "./public-source-url"
import type { StudyBuyers } from "../study/model"
import type { BrandReasoner } from "../../../infrastructure/models/brand-reasoning"
import { projectAssortment } from "./assortment"
import { commercialContext, type PriceRecord } from "./commercial"
import { observedUnderstanding, type BrandUnderstanding, type DiscoveryPayload } from "./model"
import { PRESENTATION_PROMPT } from "./prompts/presentation"
import { normalizeExcerpt, validateReferences, validateSchema } from "./validation"

const kinds = ["narrative", "finding", "quote", "comparison", "portrait", "sequence", "detail", "decision"] as const
const bases = ["observation", "interpretation", "hypothesis", "recommendation"] as const
type Passage = { basis: typeof bases[number]; refs: string[]; title: string }
export type PresentationBlock = Passage & {
  kind: typeof kinds[number]
  text: string
  rows: { label: string; text: string; refs: string[] }[]
}
export type PresentationDraft = Passage & { lead: string; blocks: PresentationBlock[] }
export type PresentationSource = {
  key: string
  kind: "page" | "owner" | "local" | "international" | "price" | "company" | "trend"
  title: string
  statement: string
  excerpt?: string
  url: string | null
  capturedAt: string
}
export type PresentationDocument = PresentationDraft & {
  version: 1
  revision: number
  createdAt: string
  brand: string
  origin: "director" | "research"
  sources: PresentationSource[]
  questions: BrandUnderstanding["openQuestions"]
}

const prose = { type: "string", minLength: 1, maxLength: 12000 }
const refs = { type: "array", items: { type: "string", minLength: 1, maxLength: 40 }, minItems: 0 }
function object<T extends Record<string, unknown>>(properties: T) {
  return { type: "object", properties, required: Object.keys(properties), additionalProperties: false }
}
const passage = { title: prose, basis: { type: "string", enum: bases }, refs }
const row = object({ label: prose, text: prose, refs })
const block = object({ ...passage, kind: { type: "string", enum: kinds }, text: prose, rows: { type: "array", items: row, minItems: 0 } })
export const PRESENTATION_SCHEMA = object({ ...passage, lead: prose, blocks: { type: "array", items: block, minItems: 0 } })

// The director chooses which existing questions still change the decision.
// Keys stay within this model call. Display and confirmation use the same
// immutable selected questions, leaving the full research record intact.
type DirectorDraft = PresentationDraft & { questionKeys?: string[] }
const directorSchema = object({ ...PRESENTATION_SCHEMA.properties, questionKeys: { ...refs, maxItems: 3 } })
const candidateQuestions = (p: DiscoveryPayload) =>
  (p.understanding?.openQuestions ?? []).map(({question, whyItMatters}, i) => ({key:"q"+(i+1),question,whyItMatters}))

const priceLabels: Record<PriceRecord["kind"], string> = {
  listed: "მითითებული ფასი", sale: "ფასდაკლებით", regular: "ჩვეულებრივი ფასი",
  from: "საწყისი ფასი", range_low: "დიაპაზონის ქვედა ზღვარი", range_high: "დიაპაზონის ზედა ზღვარი",
}

function researchSources(p: DiscoveryPayload): PresentationSource[] {
  const sources: PresentationSource[] = []
  const pages = new Map(p.sources.map(page => [page.key, { ...page, text: normalizeExcerpt(page.text) }]))
  for (const { key, sourceKey, statement, exactExcerpt } of p.evidence) {
    const page = pages.get(sourceKey)
    const excerpt = normalizeExcerpt(exactExcerpt)
    if (!page || !excerpt || !page.text.includes(excerpt)) continue
    if (!page.url) {
      // Owner notes can substantiate the interpretation. Never publish the notes themselves.
      sources.push({ kind: "owner", title: "თქვენი ინფორმაცია", key, statement: "თქვენ მიერ მოწოდებული ცნობები", url: null, capturedAt: page.capturedAt })
      continue
    }
    const url = publicSourceUrl(page.url)
    if (url) sources.push({ key, title: page.title, kind: "page", statement, url, excerpt: exactExcerpt, capturedAt: page.capturedAt })
  }
  const review = p.marketReview
  if (review) {
    for (const m of review.markets ?? []) {
      const detail = m.investigation, url = publicSourceUrl(detail?.trendUrl ?? null)
      if (detail && url) sources.push({
        key:m.key + "Trend", kind:"trend", title:m.name, statement:detail.trend, url, capturedAt:review.checkedAt,
      })
    }
    for (const kind of ["local", "international"] as const) {
      for (const [i, peer] of review[kind].entries()) {
        const url = publicSourceUrl(peer.url)
        if (!url) continue
        const key = kind + (i + 1)
        const id = peer.identity
        const title = marketTitle(peer)
        sources.push({ key, kind, title, statement: [peer.offer, peer.price].filter(Boolean).join(" · "), url, capturedAt: review.checkedAt })
        const proof = publicSourceUrl(id?.companyUrl ?? null)
        const company = id && companyLabel(id)
        if (id && company && proof) sources.push({
          key: key + "Company", kind: "company", title: id.channel, statement: company,
          url: proof, capturedAt: review.checkedAt,
        })
      }
    }
  }
  for (const record of p.prices ?? []) {
    const url = publicSourceUrl(record.url)
    if (url) sources.push({ key: record.id, kind: "price", title: record.name, url, capturedAt: record.capturedAt,
      statement: [record.sku, priceLabels[record.kind], record.amount + " " + record.currency].filter(Boolean).join(" · ") })
  }
  return sources
}

function presentationInput(p: DiscoveryPayload, sources: PresentationSource[]) {
  const commercial = commercialContext(p)
  const keys = new Set(sources.map(s => s.key))
  if (commercial.prices) commercial.prices.items = commercial.prices.items.filter(row => keys.has(row.id))
  const evidence = new Map(p.evidence.map(e => [e.id, e.key]))
  return {
    understanding: observedUnderstanding(p.understanding), candidateQuestions: candidateQuestions(p), sourceWarnings: p.sourceWarnings,
    ...commercial, catalog: p.assortment && projectAssortment(p.assortment),
    sources: sources.filter(s => s.kind !== "price").map(s => s.kind === "owner"
      ? { ...s, statement: p.evidence.find(e => e.key === s.key)?.statement }
      : s),
    marketReview: p.marketReview,
    ...(p.paidResearch?.status==="ready"?{channelAssessments:p.paidResearch.reports}:{}),
    audiences: p.hypotheses.map(({ id, brandId, createdAt, updatedAt, evidenceIds, ...segment }) => {
      void id; void brandId; void createdAt; void updatedAt
      return { ...segment, refs: evidenceIds.map(id => evidence.get(id)).filter(ref => ref && keys.has(ref)) }
    }),
    profiles: p.profiles.map(({ audience, id, brandId, generatedAt, landscapeVersion, ...profile }) => {
      void id; void brandId; void generatedAt; void landscapeVersion
      return { ...profile, audience: p.landscape?.entries.find(e => e.audience.id === audience.id)?.audience.name }
    }),
    communication: p.envelope && Object.fromEntries(Object.entries(p.envelope).filter(([key]) => !["id","brandId","generatedAt","profileIds","landscapeVersion"].includes(key))),
    ownerResponses: p.ownerResponses, ownerAudiences: p.feedback.founderAudiences.map(a => a.name),
  }
}

export function validatePresentation(value: unknown, sources: PresentationSource[]): string[] {
  const errors = validateSchema(value, PRESENTATION_SCHEMA)
  if (errors.length) return errors
  const draft = value as PresentationDraft
  const keys = sources.map(s => s.key)
  const text = (value: string, where: string) => {
    if (/<\/?[a-z][^>]*>|(?:https?:\/\/|javascript:|data:text\/)|\[[^\]]+\]\(|\*\*|^#{1,6}\s/imu.test(value)) errors.push(where + ": plain text only")
    if (value.length >= prose.maxLength - 10 && !/[.!?][”»"')]*$/u.test(value.trim())) errors.push(where + ": finish the sentence")
  }
  text(draft.title, "title")
  text(draft.lead, "lead")
  if (!draft.refs.length) errors.push("Cite the evidence behind the lead")
  errors.push(...validateReferences(draft.refs, keys, "lead"))
  draft.blocks.forEach((b, i) => {
    const name = "blocks[" + i + "]"
    text(b.title, name)
    text(b.text, name)
    if (!b.refs.length && !b.rows.some(r => r.refs.length)) errors.push(name + ": missing supporting source")
    errors.push(...validateReferences(b.refs, keys, name))
    if (b.kind === "quote" && (b.refs.length !== 1 || !sources.find(s => s.key === b.refs[0])?.excerpt)) errors.push(name + ": choose one verified public excerpt")
    if ((b.kind === "comparison" || b.kind === "sequence") && b.rows.length < 2) errors.push(name + ": provide at least two entries")
    b.rows.forEach((r, index) => {
      const label = name + ".rows[" + index + "]"
      text(r.label, label)
      text(r.text, label)
      if (!r.refs.length && (!b.refs.length || b.kind === "comparison")) errors.push(label + ": provide the source for this row")
      errors.push(...validateReferences(r.refs, keys, label))
    })
  })
  return errors
}

function documentFor(p: DiscoveryPayload, revision: number, createdAt: string, origin: PresentationDocument["origin"], draft: DirectorDraft, sources: PresentationSource[]): PresentationDocument {
  if (!p.understanding) throw new Error("Missing business understanding")
  const refs = new Set([...draft.refs, ...draft.blocks.flatMap(b => [...b.refs, ...b.rows.flatMap(r => r.refs)])])
  const index = new Map(sources.map(s => [s.key, s]))
  const {questionKeys, ...presentation} = draft
  const questions = candidateQuestions(p)
  return {
    ...presentation, version: 1, revision, createdAt, origin, brand: p.understanding.name,
    sources: [...refs].flatMap(key => index.get(key) ?? []),
    questions: questions.filter(q => questionKeys === undefined || questionKeys.includes(q.key))
      .map(({question, whyItMatters}) => ({question, whyItMatters})),
  }
}

export async function directPresentation(p: DiscoveryPayload, revision: number, at: string, reason: BrandReasoner, buyerStudy?: StudyBuyers): Promise<PresentationDocument> {
  const sources = researchSources(p)
  if (!sources.length) return sourcePresentation(p, revision, at)
  const validate = (value: unknown) => {
    if (!value || typeof value !== "object" || !("questionKeys" in value)) return validatePresentation(value, sources)
    const issues = validateSchema(value, directorSchema)
    if (issues.length) return issues
    const {questionKeys, ...draft} = value as Required<DirectorDraft>
    return [...validatePresentation(draft, sources),
      ...validateReferences(questionKeys, candidateQuestions(p).map(q => q.key), "questionKeys")]
  }
  const offerKeys = buyerStudy || p.marketReview?.markets?.length
    ? p.understanding?.offers.map((o,i) => ({ key:"o" + (i+1), name:o.name })) : undefined
  const draft = await reason<DirectorDraft>({
    step: "presentation", version: "director-presentation-v4",
    input: { ...presentationInput(p, sources), ...(buyerStudy && {buyerStudy}), ...(offerKeys && {offerKeys}) },
    schema: directorSchema, prompt: PRESENTATION_PROMPT + (p.paidResearch?.status==="ready" ?
      " Read the three independent channelAssessments. Explain in Georgian how they affect your conclusions about this business and the limits of the evidence. The app attaches all three unabridged assessments; do not copy them, invent citations or claim measured results for unconnected accounts. Separate buyer hypotheses from observed account data." : ""), validate,
  })
  if (validate(draft).length) throw Error("MODEL_CONTRACT: Invalid presentation")
  return documentFor(p, revision, at, "director", draft, sources)
}

/** A provider outage leaves the completed research available and clearly
 * labelled. No synthetic executive recommendation is made in the director's name. */
export function sourcePresentation(p: DiscoveryPayload, revision: number, at: string): PresentationDocument {
  const u = p.understanding
  if (!u) throw Error("Missing business understanding")
  const sources = researchSources(p)
  const refs = sources.filter(s => s.kind === "page" || s.kind === "owner").map(s => s.key)
  const peers = sources.filter(s => s.kind === "local" || s.kind === "international")
  const blocks: PresentationBlock[] = [
    { kind: "narrative", basis: "interpretation", title: "როგორ მუშაობს ბიზნესი", text: u.businessModel, refs, rows: [] },
    { kind: "finding", basis: "interpretation", title: "რას სთავაზობთ მომხმარებელს", text: u.valueProposition, refs, rows: [] },
  ]
  if (peers.length >= 2) blocks.push({ kind: "comparison", basis: "observation", title: "სხვა შეთავაზებები",
    text: "შედარება ასახავს კვლევის დროს გამოქვეყნებულ პირობებს.", refs: [],
    rows: peers.map(s => {
      const owner = sources.find(other => other.key === s.key + "Company")
      return { label: s.title, text: [s.statement, owner?.statement].filter(Boolean).join(" · "),
        refs: owner ? [s.key, owner.key] : [s.key] }
    }) })
  const markets = p.marketReview?.markets
  if (markets?.length && refs.length) blocks.push({
    kind: "detail", basis: "interpretation", title: "რა შევისწავლეთ",
    text: "კვლევის სიღრმე გვიჩვენებს, რა მასალა მოვიძიეთ. გაყიდვებისა და მოთხოვნის შეფასებას დამატებითი მონაცემები სჭირდება.",
    refs, rows: markets.map(m => ({
      label: m.name, text: [m.need, depthNames[m.depth], coverageNames[m.coverage]].join(" · "),
      refs: [...m.evidence.filter(ref => peers.some(peer => peer.key === ref)),
        ...sources.filter(s => s.kind === "trend" && s.key === m.key + "Trend").map(s => s.key)],
    })),
  })
  for (const pair of p.marketReview?.comparisons ?? []) {
    const a = peers.find(s => s.key === pair.first), b = peers.find(s => s.key === pair.second)
    if (!a || !b) continue
    blocks.push({ kind: "finding", basis: "hypothesis", title: positionLabels[pair.assessment],
      text: a.title + " / " + b.title + " — " + pair.reason + " " + pair.nextCheck, refs: [a.key, b.key], rows: [] })
  }
  return documentFor(p, revision, at, "research", { title: u.name, lead: u.summary, basis: "interpretation", refs, blocks }, sources)
}
