import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import test from "node:test"
import { monthlyGel, monthRange, orderToday, segmentOf, summarizeCosts, type PathFacts, type TodayItem, type UsageRow } from "../src/application/admin-console/model"
import { MODEL_PRICES, priceFor, usageCost, type UsageCounts } from "../src/application/admin-console/prices"
import { internalAdminEmails, isInternalAdminEmail } from "../src/lib/auth/internal-admin"

const call = (change: Partial<UsageCounts> = {}): UsageCounts =>
  ({ model: "gpt-5.6-terra", day: "2026-12-10", long: false, input: 0, cached: 0, cacheWrite: 0, output: 0, seconds: 0, ...change })
const near = (actual: number | null, expected: number) => assert.ok(actual !== null && Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`)

test("internal admin allowlist is explicit, trimmed, and case insensitive", () => {
  const configured = internalAdminEmails(" Ops@UNDA.pro, founder@unda.pro ,")
  assert.equal(isInternalAdminEmail("ops@unda.pro", configured), true)
  assert.equal(isInternalAdminEmail("FOUNDER@UNDA.PRO", configured), true)
  assert.equal(isInternalAdminEmail("customer@example.com", configured), false)
  assert.equal(isInternalAdminEmail("ops@unda.pro", internalAdminEmails("")), false)
})

test("every input token is billed once, at one of three rates", () => {
  near(usageCost(call({ input: 1_000_000 })), 2)
  near(usageCost(call({ input: 1_000_000, cached: 1_000_000 })), 0.2)
  near(usageCost(call({ input: 1_000_000, cached: 600_000, cacheWrite: 300_000, output: 1_000_000 })), 0.1 * 2 + 0.6 * 0.2 + 0.3 * 2.5 + 12)
  // Counts that contradict each other never produce a negative remainder.
  near(usageCost(call({ input: 100, cached: 900, cacheWrite: 50 })), (50 * 0.2 + 50 * 2.5) / 1e6)
})
test("a very long request costs more, and audio without tokens is billed by the minute", () => {
  near(usageCost(call({ long: true, input: 1_000_000, output: 1_000_000 })), 2 * 2 + 12 * 1.5)
  near(usageCost(call({ model: "gpt-4o-mini-transcribe", seconds: 90 })), 0.0045)
})
test("a past month keeps the price that was valid then", () => {
  near(usageCost(call({ model: "gpt-5.6-sol", day: "2026-11-30", output: 1_000_000 })), 20)
  near(usageCost(call({ model: "gpt-5.6-sol", day: "2026-12-01", output: 1_000_000 })), 30)
  near(usageCost(call({ model: "gpt-6.3-astra", day: "2026-12-22", input: 1_000_000, cached: 500_000, output: 1_000_000 })), 44.2)
  assert.equal(priceFor("gpt-5.6-sol-2026-07-09", "2026-12-02")?.output, 30)
  assert.equal(new Set(MODEL_PRICES.map(p => p.model + p.from)).size, MODEL_PRICES.length)
})
// A server release carries no .env files, not even the example.
const example = new URL("../.env.example", import.meta.url)
test("every model that the example settings name has a price", { skip: !existsSync(example) }, () => {
  const names = [...readFileSync(example, "utf8").matchAll(/^OPENAI_[A-Z_]*MODEL=(\S+)/gm)].map(m => m[1]!)
  assert.ok(names.length > 5)
  assert.deepEqual(names.filter(name => !priceFor(name, "2026-12-22")), [])
})

test("a summary shows what is missing instead of counting it as free", () => {
  const row = (change: Partial<UsageRow>): UsageRow => ({ ...call(), ownerId: "a", brandId: null, stage: "week", outcome: "ok", freeStudy: false, metered: true, calls: 1, ...change })
  const s = summarizeCosts([
    row({ input: 1_000_000, stage: "study", freeStudy: true }), row({ output: 1_000_000, outcome: "rejected", ownerId: null, day: "2026-12-11" }),
    row({ model: "unknown-model", input: 5, calls: 3 }), row({ metered: false, calls: 2 }),
  ])
  near(s.usd, 14); near(s.rejectedUsd, 12); near(s.freeStudyUsd, 2)
  assert.deepEqual([s.calls, s.rejectedCalls, s.unmeteredCalls], [7, 1, 2])
  assert.deepEqual(s.unpriced, [{ model: "unknown-model", calls: 3 }])
  assert.deepEqual(s.byDay.map(d => d.key), ["2026-12-10", "2026-12-11"])
  for (const part of [s.byDay, s.byStage, s.byModel, s.byOwner]) near(part.reduce((sum, x) => sum + x.usd, 0), s.usd)
})

test("a month begins at midnight in Tbilisi, and a future or malformed one is ignored", () => {
  const now = new Date("2026-12-31T21:00:00Z") // 1 January in Tbilisi
  assert.deepEqual(monthRange("2026-12", now), { key: "2026-12", from: "2026-11-30T20:00:00.000Z", to: "2026-12-31T20:00:00.000Z", days: 31, previous: "2026-11", next: "2027-01" })
  for (const value of [undefined, "2027-02", "2026-13", "x", ["2026-10"]]) assert.equal(monthRange(value, now).key, "2027-01")
})

test("the place on the path comes from facts, and waiting money comes first", () => {
  const facts = (change: Partial<PathFacts> = {}): PathFacts => ({ emailVerified: true, study: null, paying: false, refundWaiting: false, everPaid: false, ...change })
  assert.equal(segmentOf(facts({ emailVerified: false })), "unverified")
  assert.equal(segmentOf(facts()), "registered")
  assert.equal(segmentOf(facts({ study: { status: "running", stale: false } })), "studying")
  assert.equal(segmentOf(facts({ study: { status: "running", stale: true } })), "studyFailed")
  assert.equal(segmentOf(facts({ study: { status: "ready", stale: false } })), "studied")
  assert.equal(segmentOf(facts({ study: { status: "ready", stale: false }, everPaid: true })), "former")
  assert.equal(segmentOf(facts({ paying: true, everPaid: true, refundWaiting: true })), "refund")
})
test("an annual plan is spread over twelve months", () => {
  assert.ok(monthlyGel("solo", "year")! < monthlyGel("solo", "month")!)
  assert.equal(monthlyGel("missing", "month"), null)
})
test("money comes before requests, older before newer, started work last", () => {
  const item = (key: string, kind: TodayItem["kind"], since: string, status?: "pending" | "working"): TodayItem =>
    ({ key, kind, since, ownerId: null, person: "", title: "", detail: "", ...(status ? { request: { id: key, status, label: "" } } : {}) })
  assert.deepEqual(orderToday([item("started", "request", "1", "working"), item("late", "request", "3", "pending"), item("early", "request", "2", "pending"), item("cost", "cost", "0"), item("bank", "payment", "9")]).map(i => i.key),
    ["bank", "early", "late", "cost", "started"])
})
