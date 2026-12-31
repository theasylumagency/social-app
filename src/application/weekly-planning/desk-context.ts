import type { CommercialContext } from "../../blueprints/social/brand-discovery/commercial"

/** Buyer research uses the full observation ledger. At the editorial desk retain
 * the decisions, offers and relevant examples, omitting unreferenced price rows.
 * A reference in research is never permission to make a price claim. */
export function planningSummary<T extends CommercialContext>(input: T) {
  const { prices, buyerResearch, ...rest } = input
  if (!buyerResearch) return prices && prices.items.length <= 12 ? input : rest
  const observed = new Set(buyerResearch.decisions.flatMap(d => d.priceIds))
  const items = prices?.items.filter(p => observed.has(p.id))
  return {
    ...rest,
    ...(prices && items?.length ? { prices: { ...prices, items, omitted: prices.omitted + prices.items.length - items.length } } : {}),
    buyerResearch: {
      decisions: buyerResearch.decisions.map(({offerKeys, priceIds, buyer, question, value, trust, timing, noPurchase}) =>
        ({offerKeys, priceIds, buyer, question, value, trust, timing, noPurchase})),
    },
  }
}
