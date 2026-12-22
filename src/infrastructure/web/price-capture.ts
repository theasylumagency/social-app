import type { CheerioAPI } from "cheerio"
import type { ObservedPrice } from "../../blueprints/social/brand-discovery/prices"

type Selection = ReturnType<CheerioAPI>
type PriceKind = ObservedPrice["kind"]
const normalize = (v: unknown) => typeof v === "number" || typeof v === "string" ? String(v).normalize("NFC").replace(/\s+/gu, " ").trim() : ""
const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x)
const ignore = ".installment, .installments, .monthly, .monthly-price, .shipping, .delivery, .unit-price, .price-per-unit"
const periodic = /(?:\/\s*(?:[a-zა-ჰ]+)|\b(?:per|monthly|installments?|annually|daily|weekly)\b|განვადებ|თვეში|თვიურ|ყოველთვე|კვირაში|დღეში|წელიწადში|ერთეულზე|კილოგრამზე|მეტრზე)/iu
const code = (text: string) => /^(?:GEL|USD|EUR|GBP|CAD|AUD|NZD|CHF|JPY|CNY|TRY|AMD|AZN|AED|UAH|PLN|SEK|NOK|DKK|INR|HKD|SGD)$/iu.test(text) ? text.toUpperCase() : undefined

/** Normalize strings without floating-point rounding. Reject malformed grouping. */
function decimal(raw: string): string | undefined {
  let text = raw
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/u.test(text)) text = text.replaceAll(",", "")
  else if (/^\d{1,3}(?:\.\d{3})+,\d{1,2}$/u.test(text)) text = text.replaceAll(".", "")
  else if (/^\d{1,3}(?: \d{3})+(?:[.,]\d{1,2})?$/u.test(text)) text = text.replaceAll(" ", "")
  if (!/^\d{1,12}(?:[.,]\d{1,2})?$/u.test(text)) return
  return text.replace(",", ".").replace(/^0+(?=\d)/u, "").replace(/(\.\d*?)0+$/u, "$1").replace(/\.$/u, "")
}

function parsePrice(value: string, dollar: string | undefined, explicit?: string) {
  // Only a complete, standalone price signal. Never turn model numbers or installment text into a price.
  if (!value || value.length > 95) return
  const parts = /^(?:(?:prices?|ფასი|ფასები)\s*:?\s*)?(?:(from|starting (?:at|from)|საწყისი ფასი|ფასიდან|იწყება|დან)\s*:?\s*)?([a-z]{3}|[€₾$£]|ლარი)?\s*(\d[\d., ]*)\s*([a-z]{3}|[€₾$£]|ლარი)?(?:\s*[-–]?(დან))?$/iu.exec(value)
  if (!parts || (parts[2] && parts[4])) return
  const symbol = parts[2] || parts[4] || ""
  const currency = symbol === "₾" || symbol === "ლარი" ? "GEL" :
    symbol === "€" ? "EUR" : symbol === "£" ? "GBP" :
    symbol === "$" ? explicit || dollar : code(symbol) || (!symbol ? explicit : undefined)
  if (symbol === "$" && currency && !/^(?:USD|CAD|AUD|NZD|HKD|SGD)$/u.test(currency)) return
  const amount = decimal((parts[3] || "").trim())
  if (!currency || (explicit && explicit !== currency) || !amount) return
  return { amount, currency, from: Boolean(parts[1] || parts[5]) }
}

const planGroup = "#pricing,.pricing,.pricing-table,.subscription-plans,[data-pricing]"
const planCard = ".pricing-card,.price-card,.plan-card,.pricing-plan,.subscription-plan,[data-plan]"
const isPlanBox = (box: Selection) => box.is(planCard) ||
  (!!box.closest(planGroup).length && !!box.children(".cost,.price,.plan-price,.amount,[data-price],strong").length)
const billingUnit = /((?:\/\s*|per\s+)(?:month|year|mo|yr|თვე|წელი)|monthly|annually|yearly|თვეში|წელიწადში|წელში|ყოველთვიურად|ყოველწლიურად)$/iu
// Leave ordinary one-off listings inside a pricing section to the existing
// retail parser. Only subscription rows need protection from a second read.
const hasBillingUnit = ($: CheerioAPI, box: Selection) => isPlanBox(box) &&
  box.children().toArray().some(node => billingUnit.test(normalize($(node).text())))
const excludedPlan = ".installment,.installments,.financing,.shipping,.delivery,.savings,.old-price,.product-card,.product-item,li.product,[itemtype$='/Product']"
const hiddenStyle = /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important\s*)?(?:;|$)/iu

/** A selected subscription quote is not a retail installment. Only pair
 * siblings in one explicitly labeled pricing block. Do not evaluate scripts,
 * switch billing controls or extrapolate the prices of unselected options.
 * Keep the period in the variant name: that is the field carried through all
 * downstream price projections, whereas raw evidence stays private. */
export function servicePlanPrices($: CheerioAPI): ObservedPrice[] {
  const plans = new Map<string, ObservedPrice>()
  const dollar = dollarCurrency($("body").text())
  $(planCard + ",.quote,article,.plan,.service-card,[aria-live]").each((_i, element) => {
    const box = $(element)
    if (!isPlanBox(box)) return
    if (box.closest(excludedPlan).length || box.children().length > 30) return
    const label = box.children("h2,h3,h4,.plan-name,.plan-title,#plan,[data-plan-name]")
    const title = label.length ? label : box.filter(".quote").children("p:first-child")
    const cost = box.children(".price,.cost,.plan-price,.amount,[data-price],strong")
    if (title.length !== 1 || cost.length !== 1 || cost.find("del,s,ins," + excludedPlan).length || cost.is(excludedPlan)) return
    const unit = cost.next(".period,.billing-period,.unit,[data-period]")
    const hidden = title.add(cost).add(unit).add(cost.find("[style]")).add(box.parents()).add(box)
      .toArray().some(node => hiddenStyle.test($(node).attr("style") ?? ""))
    if (hidden) return
    const name = normalize(title.text())
    if (!name || name.length > 190 || /განვადებ|დაზოგ|\b(?:save|savings|installments?|financing)\b/iu.test(name)) return
    const raw = normalize(cost.text() + " " + unit.text())
    if (raw.length > 120) return
    const cadence = raw.match(billingUnit)?.[0]
    const amount = cadence ? raw.slice(0, -cadence.length).trim() : raw
    const price = parsePrice(amount, dollar)
    if (!price || (!cadence && price.amount !== "0")) return
    const variant = cadence ? name + " · " + cadence : name
    const evidence = [name, amount, cadence].filter(Boolean).join(" ")
    plans.set(evidence, { name: variant, amount: price.amount, currency: price.currency, kind: price.from ? "from" : "listed", evidence })
  })
  return [...plans.values()]
}

function dollarCurrency(text: string) {
  return /\b(?:USD|US dollars?)\b/iu.test(text) && !/\b(?:CAD|AUD|NZD|HKD|SGD|Canadian dollars?|Australian dollars?)\b/iu.test(text) ? "USD" : undefined
}

export function createPriceCollector($: CheerioAPI, plans: readonly ObservedPrice[] = []) {
  const observations = new Map<string, ObservedPrice>()
  // Bare $ is ambiguous. Only resolve it when the document explicitly says US dollars.
  const visible = $("body").clone()
  visible.find("script,style,template,noscript,[hidden],[aria-hidden='true']").remove()
  const dollar = dollarCurrency(visible.text())
  function add(name: string, sku: string, amount: string, currency: string, kind: PriceKind, evidence: string) {
    if (!name || name.length > 240 || sku.length > 240 || !amount || !currency) return
    const id = [name.toLowerCase(), sku, amount, currency]
    // A visible reduction qualifies the otherwise unlabelled schema.org amount.
    if (kind === "regular" || kind === "sale" || kind === "from")
      observations.delete(JSON.stringify([...id, "listed"]))
    const key = JSON.stringify([...id, kind])
    if (!observations.has(key)) observations.set(key, { name, ...(sku && { sku }), amount, currency, kind, evidence })
  }
  for (const p of plans) add(p.name, "", p.amount, p.currency, p.kind, p.evidence)
  function structured(product: Record<string, unknown>, parentOffer?: Record<string, unknown>) {
    const base = normalize(product.name)
    if (!base) return
    const deals = parentOffer ? [parentOffer] : Array.isArray(product.offers) ? product.offers : [product.offers]
    for (const offer of deals) {
      if (!record(offer)) continue
      // A named price option is a variant of its parent, not a new catalogue product.
      const option = normalize(offer.name)
      const name = deals.length > 1 && option && option !== base ? base + " · " + option : base
      const sku = normalize(offer.sku) || normalize(product.sku)
      const currency = code(normalize(offer.priceCurrency))
      if (!currency) continue
      for (const [key, kind] of [["price", "listed"], ["lowPrice", "range_low"], ["highPrice", "range_high"]] as const) {
        const raw = normalize(offer[key])
        const amount = decimal(raw)
        if (amount && name) add(name, sku, amount, currency, kind, JSON.stringify({ name: base, ...(option && { offerName: option }), [key]: offer[key], priceCurrency: offer.priceCurrency }))
      }
    }
  }
  function card(box: Selection, label: string, rawSku?: string) {
    // A billing period can sit in a sibling next to the price; never
    // reclassify a subscription as a one-time product price.
    if (hasBillingUnit($, box) && box.is(".service-card,[itemtype$='/Service']")) return
    const name = normalize(label)
    const sku = normalize(rawSku)
    const currencies = box.find('[itemprop="priceCurrency"]')
    if (currencies.length > 1) return
    const c = currencies.first()
    const currency = code(normalize(c.attr("content") || c.text()))
    const pending = new Map<string, ObservedPrice>()
    const selector = '[itemprop="price"], .price, .amount, .product-price, .sale-price, .regular-price, .old-price, .special-price, [data-price], ins, del, s'
    const marked = box.find(selector)
    const candidates = marked.length ? marked : box.children("b, strong, span")
    candidates.each((_i, element) => {
      const part = $(element)
      if (part.find(selector).length || part.closest(ignore).length) return
      // Preserve qualifiers surrounding a nested amount. In a sale block each
      // price is still parsed independently so old/current values cannot merge.
      const wrapper = part.parentsUntil((_j, node) => node === box.get(0), selector).last()
      const context = normalize(wrapper.length ? wrapper.text() : part.text())
      if (periodic.test(context) || wrapper.is(ignore)) return
      const old = !!part.closest("del,s,.regular-price,.old-price").length
      const sale = !!part.closest("ins,.sale-price,.special-price").length
      const oneAmount = wrapper.length && wrapper.find(selector).filter((_j, node) => !$(node).find(selector).length).length === 1
      const raw = oneAmount && /\d/u.test(context) ? context :
        normalize(part.attr("content") || part.attr("data-price") || part.text())
      const local = code(normalize(part.attr("data-currency") || wrapper.attr("data-currency")))
      if (currency && local && local !== currency) return
      const price = parsePrice(raw, dollar, local ?? currency)
      if (!price) return
      const kind = old ? "regular" : price.from ? "from" : sale ? "sale" : "listed"
      const evidence = [raw, local ?? currency ?? ""].join(" ").trim()
      pending.set(JSON.stringify([kind, price.amount, price.currency]), { name, amount: price.amount, currency: price.currency, kind, evidence })
    })
    // A multi-variant block must not assign an arbitrary price to the parent listing.
    const current = [...pending.values()].filter(p => p.kind !== "regular")
    if (current.length > 1) return
    for (const row of pending.values()) add(name, sku, row.amount, row.currency, row.kind, row.evidence)
  }
  function otherCards(selector: string, addListing: (name: string, sku?: string) => void) {
    // Portfolio cards without retail markup. Require one heading and one adjacent amount.
    $("article").each((_i, el) => {
      const box = $(el)
      if (box.closest(selector).length || box.find(selector + ", article").length || hasBillingUnit($, box)) return
      const heading = box.find("h2,h3,h4")
      if (heading.length !== 1) return
      const name = normalize(heading.find("a").first().text() || heading.text())
      const adjacent = heading.siblings("p,span").filter((_j, node) =>
        !$(node).is(ignore + ", .old-price, .regular-price") &&
        !$(node).find("del,s,ins").length && !!parsePrice(normalize($(node).text()), dollar))
      if (adjacent.length !== 1) return
      const raw = normalize(adjacent.text())
      const price = parsePrice(raw, dollar)
      if (price) {
        const sku = normalize(box.attr("data-sku"))
        add(name, sku, price.amount, price.currency, price.from ? "from" : "listed", raw)
        addListing(name, sku)
      }
    })
    // Bounded sibling field groups with an explicit title/name and price pair.
    $("span,dt,th,label").each((_i, el) => {
      const key = $(el)
      if (key.children().length || !/^(?:price|ფასი):?$/iu.test(normalize(key.text())) || key.closest(selector).length) return
      const row = key.parent()
      if (row.children().length !== 2 || key.next().length !== 1 || key.next().find("del,s,ins").length) return
      if (key.next().is("del,s,ins,.old-price,.regular-price")) return
      const raw = normalize(key.next().text())
      const price = parsePrice(raw, dollar)
      if (!price) return
      const titleRow = row.siblings().filter((_j, node) => $(node).children().length === 2 && /^(?:title|name|დასახელება|სახელი):?$/iu.test(normalize($(node).children().first().text())))
      if (titleRow.length !== 1) return
      const name = normalize(titleRow.children().last().text())
      add(name, "", price.amount, price.currency, price.from ? "from" : "listed", raw)
      addListing(name)
    })
  }
  return { structured, card, otherCards, results: () => [...observations.values()] }
}
