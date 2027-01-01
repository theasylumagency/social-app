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
  noPurchase: text, value: text, priceReasoning: { ...text, minLength: 0 }, trust: text, timing: text,
  marketComparison: { ...text, minLength: 0, maxLength: 1050 }, firstTest: text, disconfirm: text,
}
export const BUYER_SCHEMA = {
  type: "object", additionalProperties: false, required: ["decisions"], properties: {
    decisions: { type: "array", minItems: 1, maxItems: 10, items: {
      type: "object", additionalProperties: false, required: Object.keys(fields), properties: fields,
    } },
  },
}
export const BUYER_PROMPT = `Investigate what happens in a person's life or work that leads to a choice. Start before the assumed product. Find the question that matters to the person. Those who use, advise, choose and pay can differ. Explore practical, personal or emotional motives when they help explain a choice, without prescribing any feeling. You choose where to go deeper.
Distinguish observation from interpretation. Colleagues' analyses, experience and decision guides are leads. Challenge or extend them freely. Only attribute words to a customer with direct evidence. An inferred question is your hypothesis. Keep private notes and identifying details out of the answer. Leave unknown outcomes open.
Group offers by real decisions, covering every supplied offerKey at least once, including secondary lines. Link included services to the purchase they affect. Consider alternatives including solving the problem without buying. Where relevant distinguish switching products with the same seller, switching sellers, and postponing purchase.
Use existing market work as context. In marketComparison mention a concrete difference only if it changes this buyer's choice, otherwise return "". Market mapping and ranking belong to colleagues.
${POSITION_RULE}
In value explain what could tip this decision. In firstTest choose a simple observation or neutral question that tests that very explanation. Where possible compare outcomes among buyers facing the same choice. Distinguish whether a benefit exists from whether it influenced the decision. In disconfirm say what result of that same test would change your mind. Avoid steering the buyer toward your hypothesis. Listing detail and unrelated counts cannot establish demand.
Cite only relevant observed prices using exact priceIds from prices.items. priceIdsByOffer identifies known links, not a quota. Use those IDs only for their linked offers. For other items check the product and variant yourself. Explain any cited price in priceReasoning. If none fits, return [] and leave priceReasoning empty or explain a material unknown. Separate currencies, variants, sale, former, from and listed amounts. An observed price is not a current quote. Do not invent prices, terms, costs or demand.
No campaign copy, creative directions or authorization to act. Return concise, complete, natural Georgian sentences. Keep IDs unchanged.`

const normalized = (s: string) => s.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase()

// Join prices to the actual listing, never to a nearby price or to words in a title.
// Only an unambiguous category is useful. Neither URLs nor the catalogue leave here.
function priceCategories(p: DiscoveryPayload, prices: ReturnType<typeof priceContext>) {
  if (!p.assortment?.rows.length || !prices?.items.length) return
  const key = (url: string, name: string, sku?: string) => JSON.stringify([url, normalized(name), sku ?? ""])
  const categories = new Map<string, Set<string>>()
  for (const row of p.assortment.rows) {
    if (row.kind === "category") continue
    for (const url of row.sources) {
      const id = key(url, row.name, row.sku)
      const found = categories.get(id) ?? new Set<string>()
      found.add(normalized(row.category ?? ""))
      categories.set(id, found)
    }
  }
  const visible = new Set(prices.items.map(item => item.id))
  const byPrice: Record<string,string> = {}
  for (const item of p.prices ?? []) {
    if (!visible.has(item.id) || !URL.canParse(item.url)) continue
    const url = new URL(item.url)
    url.hash = ""
    const matches = categories.get(key(url.href, item.name, item.sku))
    if (matches?.size === 1 && !matches.has("")) byPrice[item.id] = [...matches][0]!
  }
  return byPrice
}

export function makeBuyerInput(p: DiscoveryPayload, audiences: unknown) {
  const u = p.understanding!
  const prices = priceContext(p.prices)
  const categories = priceCategories(p, prices)
  const offers = u.offers.map(({ name, description }, i) => ({ offerKey: "o" + (i + 1), name, description }))
  const categoryOwners: Record<string,string> = {}
  for (const [id, category] of Object.entries(categories ?? {})) {
    const matches = offers.filter(o => normalized(o.name) === category)
    if (matches.length === 1) categoryOwners[id] = matches[0]!.offerKey
  }
  return {
    business: u.summary, positioning: u.positioning, offers,
    audiences, observations: [...u.distinctiveSignals, ...u.audienceSignals].map(x => x.statement),
    constraints: u.constraints, prices: prices ?? null,
    ...(Object.keys(categoryOwners).length ? { categoryOwners } : {}),
  }
}
export function buyerPriceOwners(input: ReturnType<typeof makeBuyerInput>) {
  const bound = new Map<string, string>()
  for (const item of input.prices?.items ?? []) {
    const matches = input.offers.filter(o => normalized(o.name) === normalized(item.name))
    const category = input.categoryOwners?.[item.id]
    if (matches.length === 1) bound.set(item.id, matches[0]!.offerKey)
    else if (!matches.length && category) bound.set(item.id, category)
  }
  return bound
}

// A category may be unavailable in older captures. Detect a swapped reference
// only for one explicit quote pointing to a different observed amount. Do not
// guess the right product by price or require a number in a qualitative answer.
function conflictingQuote(row: BuyerDecision, prices: NonNullable<ReturnType<typeof priceContext>>) {
  if (row.priceIds.length !== 1) return false
  const cited = prices.items.find(item => item.id === row.priceIds[0])
  if (!cited) return false
  const quotes = [...normalized(row.priceReasoning).matchAll(
    /(?<![\p{L}\d.,])(\d{1,3}(?: \d{3})+|\d+)(?:[.,](\d{1,2}))? *(₾|ლარ\p{L}*|[a-z]{3})(?!\p{L})/gu)]
  if (quotes.length !== 1) return false
  const [,whole,fraction,unit] = quotes[0]!
  const currency = unit === "₾" || unit!.startsWith("ლარ") ? "GEL" : unit!.toUpperCase()
  const amount = Number(whole!.replaceAll(" ","") + "." + (fraction ?? "0"))
  return currency === cited.currency && Number(cited.amount) !== amount &&
    prices.items.some(item => item.currency === currency && Number(item.amount) === amount)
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
    // Catch a repeated placeholder across the whole reasoning chain, without a
    // blacklist of emotions, words or legitimately unknown individual fields.
    const reasoning = [row.question, row.value, row.firstTest, row.disconfirm]
      .map(s => normalized(s).replace(/[\p{P}\s]+$/u, ""))
    if (new Set(reasoning).size === 1)
      errors.push("Give a concrete question and a way to test its explanation instead of repeating one placeholder.")
    if (row.priceIds.length && !row.priceReasoning.trim())
      errors.push("Explain how the cited price bears on the choice or omit the reference.")
    if (row.offerKeys.some(k => !available.has(k))) errors.push("Unknown offerKey. Use only supplied keys.")
    if (row.priceIds.some(k => !prices.has(k))) errors.push("Unknown priceId. Use only supplied IDs.")
    if (input.prices && !bound.has(row.priceIds[0] ?? "") && conflictingQuote(row, input.prices))
      errors.push("The quoted amount matches a different observed price. Check the item and variant, explain a derived amount or omit the ID.")
    if (row.priceIds.some(id => bound.has(id) && !row.offerKeys.includes(bound.get(id)!)))
      errors.push("Price belongs to a different offer. Match the item, not merely its currency or amount.")
    if (new Set(row.priceIds).size !== row.priceIds.length || new Set(row.offerKeys).size !== row.offerKeys.length)
      errors.push("Duplicate offer or price reference within one record.")
    row.offerKeys.forEach(k => outstanding.delete(k))
  }
  if (outstanding.size) errors.push("Missing offerKeys " + [...outstanding].join(", "))
  return errors
}
