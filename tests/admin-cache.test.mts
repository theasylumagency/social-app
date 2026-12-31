import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { JSDOM } from "jsdom"
import { CostsView } from "../src/app/admin/views"
import { monthRange, summarizeCosts, summarizePromptCache, type UsageRow } from "../src/application/admin-console/model"
import { cacheEconomics, usageCost } from "../src/application/admin-console/prices"

const row = (overrides: Partial<UsageRow> = {}): UsageRow => ({
  model: "gpt-6.3-astra", day: "2026-12-30", long: false, input: 100_000, cached: 50_000, cacheWrite: 20_000,
  output: 0, searches: 0, seconds: 0, ownerId: "owner", brandId: "brand", stage: "week", outcome: "ok",
  freeStudy: false, metered: true, cacheReported: true, calls: 1, ...overrides,
})
const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} differs from ${expected}`)

test("the no-cache baseline prices identical input and nets write premiums, even for rejected work", () => {
  const call = row({ output: 10_000, searches: 2, outcome: "rejected" })
  const result = cacheEconomics(call)!
  near(result.baselineUsd, .8)
  near(result.inputUsd, .46)
  near(result.readDiscountUsd, .38)
  near(result.writePremiumUsd, .04)
  near(result.netUsd, .34)
  near(usageCost(call)!, .46 + .4 + .02)
  near(summarizeCosts([call]).usd, .88)
  near(summarizePromptCache([call]).netUsd, .34)
  const cold = row({ cached: 0, cacheWrite: 100_000 })
  near(cacheEconomics(cold)!.netUsd, -.2)
  const uncached = row({ cached: 0, cacheWrite: 0 })
  near(cacheEconomics(uncached)!.netUsd, 0)
})

test("long requests, dated prices and reported TTL splits follow the ledger rate without double billing", () => {
  const call = row({ input: 400_000, long: true, cacheWrite12h: 10_000 })
  const input = (330_000 * 16 + 50_000 * .8 + 10_000 * 20 + 10_000 * 40) / 1_000_000
  near(cacheEconomics(call)!.inputUsd, input)
  near(usageCost(call)!, input)
  near(cacheEconomics(call)!.netUsd, 6.4 - input)
  const sol = row({ model: "gpt-5.6-sol", day: "2026-11-30" })
  near(cacheEconomics(sol)!.netUsd,.16)
  near(cacheEconomics({ ...sol, day: "2026-12-01" })!.netUsd,.2)
  assert.equal(cacheEconomics({ ...sol, cacheWrite12h: 1 }),null)
})

test("coverage distinguishes missing counts from unpriced models and excludes media", () => {
  const data = summarizePromptCache([
    row(), row({ stage:"posts", model:"unknown", cached: 10, input: 100, cacheWrite: 0, calls: 3 }),
    row({ metered: false }), row({ cacheReported: false }), row({ cached: 110_000 }), row({ cacheWrite: -1 }),
    row({ cacheWrite12h: 20_001 }), row({ mediaReview: true }), row({ stage: "videos" }),
    row({ stage: "voice" }), row({ stage: "images" }),
  ])
  assert.deepEqual([data.calls,data.measuredCalls,data.pricedCalls],[9,4,1])
  assert.deepEqual([data.input,data.cached,data.written],[100_100,50_010,20_000])
  assert.equal(data.byStageModel.length,2)
  near(data.netUsd,.34)
})

function cacheView(rows: UsageRow[]) {
  const month = monthRange("2026-12", new Date("2026-12-30"))
  const costs = { summary: summarizeCosts(rows), promptCache: summarizePromptCache(rows), previousUsd: 0,
    people: new Map(), studies: { finished: 0, usd: 0 }, converted: 0 }
  return JSDOM.fragment(renderToStaticMarkup(createElement(CostsView,{ costs, month, current: month.key, rate: null }))).querySelector("#prompt-cache")
}

test("the admin explains a net increase, missing data, and the model breakdown", () => {
  const panel = cacheView([row({ cached: 0 }),row({cacheReported: false}),row({model:"no-rate"})])!
  assert.match(panel.textContent!,/დამატებითი ხარჯი/)
  assert.match(panel.textContent!,/−\$0\.04/)
  assert.match(panel.textContent!,/მონაცემები არასრულია/)
  assert.match(panel.textContent!,/ტარიფი უცნობია/)
  assert.equal(panel.querySelectorAll("tbody tr").length, 2)
  assert.match(cacheView([row({cacheReported: false})])!.textContent!,/უცნობია/)
  assert.equal(cacheView([row({stage:"images"})]), null)
})
