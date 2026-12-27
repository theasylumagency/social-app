import assert from "node:assert/strict"
import test from "node:test"
import { describeBuyers, editStudy, researchMarket, shortReport, strategyInput, writeSample } from "../src/application/short-study/steps"
import { emptyDiscovery } from "../src/blueprints/social/brand-discovery/model"
import { adviseBuyers, adviseMarket, siteConditions } from "../src/blueprints/social/study/model"
import { createBrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { note, understanding } from "./brand-discovery-fixture"
import { buyers, provider, sample } from "./short-study-fixture"
import { strategyProposal } from "./social-strategy-fixture"

const now = new Date("2026-12-27T12:00:00Z")
const website = "https://workshop.ge/"
const text = ["გარანტია: 3 წელი", "გ".repeat(15000), "გარანტია: 12 თვე"].join("\n")
const payload = { ...emptyDiscovery({ website, notes: note, language: "ka" }), understanding,
  sources: [{ key: "s1", url: website + "product/00680", title: "MQ177-4", text, capturedAt: now.toISOString() }] }

test("both warranty terms reach the creative and editorial stages even beyond the excerpt limit, without another call", async () => {
  assert.deepEqual(siteConditions([text]), ["გარანტია: 3 წელი", "გარანტია: 12 თვე"])
  const requests: Parameters<typeof provider>[0] = []
  const reason = createBrandReasoner(async () => {}, { apiKey: "unused", model: "gpt-6.2-sol", fetch: provider(requests) })
  const market = await researchMarket(payload, reason, now, "ტან ტანი")
  const result = await describeBuyers(payload, market, reason)
  const strategy = strategyProposal()
  const input = strategyInput(payload, market, result, now)
  const draft = await writeSample(payload, market, result, strategy, "", "", reason, now)
  await editStudy(payload, market, result, draft, reason)
  assert.equal(requests.length, 4)
  const report = shortReport(payload, market, result, draft, strategy)
  assert.equal(report.conflicts?.length, 1)
  assert.deepEqual(report.conflicts?.[0]?.excerpts, ["გარანტია: 3 წელი", "გარანტია: 12 თვე"])
  assert.deepEqual(report.conflicts, input.sourceFacts)
  for (const [i, request] of requests.entries()) {
    const data = JSON.parse(request.input)
    assert.deepEqual((data.facts ?? data).sourceFacts, report.conflicts)
    assert.equal(data.ownerComparisons, i === 0 ? "ტან ტანი" : undefined)
    assert.match(request.instructions, /disputed claim/)
  }
})

test("unmatched offers retain price, coverage and a specific unknown in the owner's comparison", () => {
  const contrast = "კვირაში 1–2 პოსტი ორ გვერდზე. უცნობია, რაოდენობა თითოეულ გვერდს ეხება თუ ორივეს ერთად."
  const competitor = { name: "DoSocial", url: "https://dosocial.ge/pricing/", offer: "Mini", price: "350 ₾ თვეში", contrast }
  const market = { competitors: [competitor], social: [], patterns: [], searchedAt: now.toISOString() }
  const difference = "Single თვეში 349 ₾ ღირს, Mini კი 350 ₾. პოსტების თანაბარი რაოდენობა არ დასტურდება."
  const compared = { ...buyers, difference }
  assert.deepEqual(adviseBuyers(compared, []), [])
  assert.deepEqual(adviseMarket(market), [])
  const report = shortReport(payload, market, compared, sample, strategyProposal())
  assert.equal(report.difference, difference)
  assert.deepEqual(report.competitors, [competitor])
})
