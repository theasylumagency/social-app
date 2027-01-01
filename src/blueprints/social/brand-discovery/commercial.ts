import { POSITION_RULE } from "./market-position"
import type { ObservedPrice } from "./prices"
import type { DiscoveryPayload } from "./model"
import type { WebsiteCorpusPage } from "../../../infrastructure/web/brand-model-extraction"

/** Observation only. The authoritative snapshot stays with the dossier, even if
 * a writer cannot mention this price or a model omits it from a summary. */
export type PriceRecord = ObservedPrice & { id: string; url: string; capturedAt: string }
export function capturePrices(pages: readonly WebsiteCorpusPage[], capturedAt: string): PriceRecord[] {
  const seen = new Set<string>()
  const records: PriceRecord[] = []
  for (const page of pages) for (const item of page.prices ?? []) {
    if (!item.name.trim() || !item.evidence.trim() || !/^[A-Z]{3}$/.test(item.currency) ||
        !/^\d+(?:\.\d+)?$/.test(item.amount) || !Number.isFinite(Number(item.amount))) continue
    const identity = JSON.stringify([page.url, item.sku, item.name, item.kind, item.amount, item.currency])
    if (seen.has(identity)) continue
    seen.add(identity)
    records.push({ ...item, id: "p" + (records.length + 1), url: page.url, capturedAt })
  }
  return records
}

// Leave source text, URLs and duplicate page data out of the creative prefix.
// Never merge on product name alone, mix currencies or turn prior prices into offers.
export function priceContext(rows: readonly PriceRecord[] = [], budget = 42000) {
  if (!rows.length) return undefined
  const items: Pick<PriceRecord, "id" | "name" | "sku" | "amount" | "currency" | "kind">[] = []
  // On a very large list, make rare price groups and range endpoints visible.
  // Use only fields that survive the planning snapshot. Within budget original
  // order is retained. The complete ledger remains in storage in either case.
  const bands = new Map<string, PriceRecord[]>()
  for (const row of rows) {
    const key = row.currency + ":" + row.kind
    if (!bands.has(key)) bands.set(key, [])
    bands.get(key)!.push(row)
  }
  const priority = new Set<PriceRecord>()
  for (const band of bands.values()) {
    const sorted = band.sort((a,b) => Number(a.amount) - Number(b.amount))
    priority.add(sorted[0]!)
    priority.add(sorted[sorted.length - 1]!)
  }
  const indices = new Map(rows.map((row, i) => [row.id, i]))
  for (const { id, name, sku, amount, currency, kind } of [...priority, ...rows.filter(r => !priority.has(r))]) {
    const item = { id, name, ...(sku ? { sku } : {}), amount, currency, kind }
    const size = JSON.stringify(item).length + 1
    if (budget < size) continue
    items.push(item)
    budget -= size
  }
  items.sort((a,b) => indices.get(a.id)! - indices.get(b.id)!)
  return { status: "observed_only" as const, capturedAt: rows[0]!.capturedAt, items,
    omitted: rows.length - items.length }
}
export type BuyerDecision = {
  offerKeys: string[]
  priceIds: string[]
  buyer: string
  question: string
  alternatives: string[]
  noPurchase: string
  value: string
  priceReasoning: string
  trust: string
  timing: string
  marketComparison: string
  firstTest: string
  disconfirm: string
}
export type BuyerResearch = { decisions: BuyerDecision[] }
export type CommercialContext = { decisionOffers?: { offerKey: string; name: string }[]; prices?: NonNullable<ReturnType<typeof priceContext>>; buyerResearch?: BuyerResearch }
// Older jobs can contain richer objects. Rebuild the outbound allowlist even
// when resuming from a stored creative input, never pass through raw records.
export function commercialProjection(input: CommercialContext): CommercialContext {
  const out: CommercialContext = {}
  // Older saved creative inputs can still contain the entire price ledger.
  // Reapply the same projection before sending them to any model.
  if (input.prices) {
    const { capturedAt, items:all } = input.prices
    const cited = new Set(input.buyerResearch?.decisions.flatMap(d=>d.priceIds))
    const items = all.filter(item=>cited.has(item.id))
    const omitted = input.prices.omitted + all.length - items.length
    if (items.length) out.prices = { status: "observed_only", capturedAt, items: items.map(({ id, name, sku, amount, currency, kind }) =>
      ({ id, name, ...(sku ? { sku } : {}), amount, currency, kind })), omitted }
  }
  if (input.decisionOffers) out.decisionOffers = input.decisionOffers.map(({ offerKey, name }) => ({ offerKey, name }))
  if (input.buyerResearch) {
    out.buyerResearch = { decisions: input.buyerResearch.decisions.map((d) => ({
      offerKeys: [...d.offerKeys], priceIds: [...d.priceIds], buyer: d.buyer, question: d.question,
      alternatives: [...d.alternatives], noPurchase: d.noPurchase, value: d.value,
      priceReasoning: d.priceReasoning, trust: d.trust, timing: d.timing,
      marketComparison: d.marketComparison, firstTest: d.firstTest, disconfirm: d.disconfirm,
    })) }
  }
  return out
}
export function commercialContext(p: Pick<DiscoveryPayload, "prices" | "buyerResearch"> & Partial<Pick<DiscoveryPayload, "understanding">>): CommercialContext {
  const prices = priceContext(p.prices)
  const decisionOffers = p.buyerResearch && p.understanding?.offers.map(({name}, i) => ({ offerKey: "o" + (i + 1), name }))
  return { ...(prices ? { prices } : {}), ...(p.buyerResearch ? { buyerResearch: p.buyerResearch } : {}), ...(decisionOffers ? { decisionOffers } : {}) }
}

const text = { type: "string", minLength: 1, maxLength: 480 }
const refs = { type: "array", items: { type: "string", maxLength: 24 }, minItems: 0 }
const fields = {
  offerKeys: { ...refs, minItems: 1 }, priceIds: refs, buyer: text, question: text,
  alternatives: { type: "array", minItems: 1, maxItems: 4, items: text },
  noPurchase: text, value: text, priceReasoning: text, trust: text, timing: text,
  marketComparison: { ...text, maxLength: 1050 }, firstTest: text, disconfirm: text,
}
export const BUYER_SCHEMA = {
  type: "object", additionalProperties: false, required: ["decisions"], properties: {
    decisions: { type: "array", minItems: 1, maxItems: 10, items: {
      type: "object", additionalProperties: false, required: Object.keys(fields), properties: fields,
    } },
  },
}
export const BUYER_PROMPT = `Investigate the buying decision before recommending a market. Treat your analysis as hypotheses, never client facts. Cover every supplied offerKey at least once. Group lines only if they truly share the same decision. Include secondary lines. Choose the grouping by decision.
Start upstream of the assumed product. Choose the perspective and moment that illuminate the decision. The person using, recommending, choosing or paying may be different. Capture the question that matters to them, without imposing a mood. Distinguish observed behavior from interpretation. Consider substitutes, delay and trust where relevant. If the evidence does not support an inference, say so.
${POSITION_RULE}
Where relevant distinguish switching products with the same seller, switching sellers, and postponing purchase. Keep unknown outcomes open. Link included services to the purchase they affect. In firstTest compare outcomes among buyers facing the same choice. Counts from unrelated categories and the detail of a listing cannot establish demand.
Use exact priceIds from prices.items for relevant comparisons. Prefer the boundaries of an observed range and distinctive examples. Keep currencies, variants, sale, former, from and listed amounts separate. If an amount is absent use an empty list and say what is unknown. Do not invent comparable prices, margins, delivery, reach, advertising cost or demand. An advertised amount is not a confirmed current offer. Treat competing or outdated evidence as uncertain.
Independently compare plausible markets for each purchase using price, alternative purchases, positioning, access, awareness and the economics of reaching and serving the buyer. Separate where the seller works from where the buyer is. A language, currency, calendar or one event alone proves no demand. Respect actual service constraints. Say if geography is undetermined. Propose the most informative low-cost first test and a result that would change your mind. No campaign copy or creative directions. Never treat hypotheses as permission to act. Finish every sentence. Return natural Georgian prose and keep IDs unchanged.`
export function makeBuyerInput(p: DiscoveryPayload, audiences: unknown) {
  const u = p.understanding!
  return {
    business: u.summary, positioning: u.positioning, offers: u.offers.map(({ name, description }, i) =>
      ({ offerKey: "o" + (i + 1), name, description })),
    audiences, observations: [...u.distinctiveSignals, ...u.audienceSignals].map(x => x.statement),
    constraints: u.constraints, prices: priceContext(p.prices) ?? null,
  }
}
export function buyerPriceOwners(input: ReturnType<typeof makeBuyerInput>) {
  // Only bind exact, unique offer names. A translated line or product group
  // cannot safely be inferred from tokens, shared prices or list order.
  const clean = (text: string) => text.normalize("NFKC").trim().toLowerCase()
  const bound = new Map<string, string>()
  for (const item of input.prices?.items ?? []) {
    const matches = input.offers.filter(o => clean(o.name) === clean(item.name))
    if (matches.length === 1) bound.set(item.id, matches[0]!.offerKey)
  }
  return bound
}
export function validateBuyerResearch(result: BuyerResearch, input: ReturnType<typeof makeBuyerInput>) {
  const available = new Set(input.offers.map(o => o.offerKey))
  const outstanding = new Set(available)
  const prices = new Set(input.prices?.items.map(p => p.id))
  const bound = buyerPriceOwners(input)
  const errors: string[] = []
  for (const row of result.decisions) {
    for (const [key, value] of Object.entries(row)) {
      if (typeof value === "string" && value.length >= 480 && !/[.!?…]["“”»]?$/u.test(value.trim()))
        errors.push("Finish the clipped sentence in " + key + " without changing the analysis.")
    }
    if (row.offerKeys.some(k => !available.has(k))) errors.push("Unknown offerKey. Use only supplied keys.")
    if (row.priceIds.some(k => !prices.has(k))) errors.push("Unknown priceId. Use only supplied IDs.")
    if (row.priceIds.some(id => bound.has(id) && !row.offerKeys.includes(bound.get(id)!)))
      errors.push("Price belongs to a different offer. Match the item, not merely its currency or amount.")
    if (new Set(row.priceIds).size !== row.priceIds.length || new Set(row.offerKeys).size !== row.offerKeys.length)
      errors.push("Duplicate offer or price reference within one record.")
    row.offerKeys.forEach(k => outstanding.delete(k))
  }
  for (const key of new Set(bound.values())) {
    if (!result.decisions.some(d => d.offerKeys.includes(key) && d.priceIds.some(id => bound.get(id) === key)))
      errors.push("Reference the observed price for " + key)
  }
  if (outstanding.size) errors.push("Missing offerKeys " + [...outstanding].join(", "))
  if (prices.size && !result.decisions.some(x => x.priceIds.length))
    errors.push("Review observed prices, reference relevant priceIds, and discuss uncertainties.")
  return errors
}
