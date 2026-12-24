import type { CheerioAPI } from "cheerio"
import type { ObservedPrice } from "../../blueprints/social/brand-discovery/prices"
import type { PriceSwitch } from "../../blueprints/social/brand-discovery/price-switch"

/** A pricing block with a choice shows one price and keeps the others in its
 * script. We never run that script. Only a short excerpt around the price that
 * the page already displays is kept, for a separate reading step. */
const group = "#pricing,.pricing,.pricing-table,.subscription-plans,.calculator,[data-pricing]"
const clean = (value: string) => value.replace(/\s+/gu, " ").trim()

export function switchOptions($: CheerioAPI): string[] {
  const labels = new Set<string>()
  $(group).each((_i, element) => {
    const box = $(element)
    box.find('input[type="radio"],input[type="checkbox"]').each((_j, node) => {
      const input = $(node), id = input.attr("id")
      const label = input.closest("label").length ? input.closest("label").text() : id ? box.find("label").filter((_k, l) => $(l).attr("for") === id).text() : ""
      labels.add(clean(label || input.attr("aria-label") || ""))
    })
    box.find('select option,[role="tab"],button[aria-pressed]').each((_j, node) => { labels.add(clean($(node).text())) })
  })
  labels.delete("")
  const options = [...labels].filter(label => label.length <= 60)
  return options.length >= 2 ? options.slice(0, 16) : []
}

/** Same-origin scripts only, in document order. Third-party code is not the brand's price list. */
export function scriptUrls($: CheerioAPI, pageUrl: string): URL[] {
  const origin = new URL(pageUrl).origin, found = new Map<string, URL>()
  $("script[src]").each((_i, element) => {
    try {
      const url = new URL($(element).attr("src")!, pageUrl)
      if (url.origin === origin && !/(?:analytics|gtag|gtm|pixel|jquery|polyfill|vendor|framework)/iu.test(url.pathname)) found.set(url.href, url)
    } catch { /* An invalid address is not a script. */ }
  })
  return [...found.values()].slice(0, 4)
}

const inline = ($: CheerioAPI) => $("script:not([src])").toArray().map(node => $(node).text()).filter(code => code.length < 200_000)

/** Anchor on a displayed amount. An unrelated number in a bundle has no plan next to it. */
export function priceExcerpt(code: string, prices: readonly ObservedPrice[]): string | null {
  for (const { amount } of prices) {
    if (!(Number(amount) > 0) || amount.length < 2) continue
    for (const match of code.matchAll(new RegExp("(?<![\\d.])" + amount.replace(".", "\\.") + "(?![\\d.])", "g"))) {
      const excerpt = code.slice(Math.max(0, match.index - 700), match.index + 900)
      const others = new Set((excerpt.match(/(?<![\w.#-])\d{2,7}(?:\.\d{1,2})?(?![\w%])/gu) ?? []).filter(n => n !== amount))
      if (others.size >= 2 && /["'`][^"'`\n]{2,80}["'`]/u.test(excerpt)) return excerpt
    }
  }
  return null
}

export async function readSwitch($: CheerioAPI, pageUrl: string, prices: readonly ObservedPrice[], load: (url: URL) => Promise<string>): Promise<PriceSwitch | undefined> {
  const options = switchOptions($)
  if (!options.length || !prices.some(p => Number(p.amount) > 0)) return
  for (const code of inline($)) {
    const excerpt = priceExcerpt(code, prices)
    if (excerpt) return { options, excerpt, url: pageUrl }
  }
  for (const url of scriptUrls($, pageUrl)) {
    const excerpt = priceExcerpt(await load(url).catch(() => ""), prices)
    if (excerpt) return { options, excerpt, url: pageUrl }
  }
}
