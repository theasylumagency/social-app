import assert from "node:assert/strict"
import test from "node:test"
import { claimSources } from "../src/application/weekly-planning/claim-sources"
import { emptyDiscovery, planningDiscoveryPayload } from "../src/blueprints/social/brand-discovery/model"
import type { PlanningRun } from "../src/blueprints/social/weekly-planning/model"
import { understanding } from "./brand-discovery-fixture"

const at = "2026-09-07T10:00:00.000Z"
const capturedAt = "2026-09-06T10:00:00.000Z"
const url = "https://www.workshop.example/service"
const offer = "We repair leather bags."
const signal = "We keep the original patina."
const service = "ზომის შერჩევაში კონსულტანტი დაგეხმარებათ."
const citation = (exactExcerpt: string) => ({ sourceKey: "s1", exactExcerpt })
const evidence = (exactExcerpt: string, key = "e1") => ({ ...citation(exactExcerpt), id: "id-" + key, key, statement: "Unverified interpretation" })

function fixture(): PlanningRun {
  const payload = emptyDiscovery({ website: "workshop.example", notes: "Private founder notes", language: "ka" })
  payload.sources = [{ key: "s1", title: "Private title", url, text: offer, capturedAt }]
  payload.evidence = [evidence(offer)]
  return {
    id: "run", ownerId: "owner", brandId: "brand", week: "2026-09-07", version: 1, status: "ready", step: "ready",
    createdAt: at, updatedAt: at, error: null, leaseUntil: null,
    payload: { basis: { sessionId: "session", revision: 1, confirmedAt: capturedAt, payload },
      priority: "", revisionNote: "", previousVersion: null, priorWeeks: [], plannedOn: "2026-09-07",
      objective: null, focus: null, directions: [], adaptation: [], experiment: null, review: null, plan: null },
  }
}

test("only verbatim public page excerpts survive, including signals and separately cited presentation passages", () => {
  const run = fixture(), p = run.payload.basis.payload
  const extra = "Our studio is open on Saturdays."
  const detail = "The workshop also repairs boots."
  p.sources[0]!.url += "?utm_campaign=private#private"
  p.sources[0]!.text = [offer, signal, extra, detail, "Other private content."].join("\n")
  p.sources.push({ key: "founder", title: "Notes", text: p.input.notes, url: null, capturedAt })
  p.evidence.push(evidence(extra, "e3"), evidence("Never observed on this page.", "e4"), { ...evidence(p.input.notes, "e5"), sourceKey: "founder" })
  p.understanding = { ...understanding, offers: [{ name: "Private name", description: "Private description", ...citation(offer) }],
    distinctiveSignals: [{ statement: "Unverified opinion", ...citation(signal) }] }
  p.presentation = { version: 1, revision: 1, createdAt: capturedAt, brand: "Workshop", origin: "research",
    basis: "observation", title: "Study", lead: "Private interpretation", refs: ["e2"], blocks: [], questions: [],
    sources: [{ key: "e2", title: "Work", kind: "page", statement: "Private summary", excerpt: detail, url, capturedAt }] }
  const result = claimSources(run, at)
  assert.deepEqual(result.map(r => r.excerpt), [offer, signal, extra, detail])
  assert.deepEqual(claimSources(structuredClone(run), at), result)
  assert.equal(new Set(result.map(s => s.ref)).size, result.length)
  assert.doesNotMatch(JSON.stringify(result), /private|unverified|never observed/i)
  for (const row of result) {
    assert.equal(row.url, url)
    assert.equal(row.capturedAt, capturedAt)
    assert.equal(row.validUntil, "2026-09-13T20:00:00.000Z")
  }
  const item = p.presentation.sources[0]!
  p.presentation.revision = 2
  assert.equal(claimSources(run, at).length, 3)
  p.presentation.revision = 1
  for (const change of [{ kind: "owner" }, { kind: "price" }, { kind: "local" }, { url: url + "/other" },
    { capturedAt: at }, { capturedAt: "" }, { excerpt: "Not on the page." }] as const) {
    p.presentation.sources = [{ ...item, ...change }]
    assert.equal(claimSources(run, at).length, 3)
  }
  run.payload.basis.payload = planningDiscoveryPayload(p)
  assert.deepEqual(claimSources(run, at), [])
})

test("only matching page passages supplement citations, including inflected terms", () => {
  const run = fixture(), p = run.payload.basis.payload
  p.evidence = []
  const hours = "Evening hours are available on Mondays."
  p.sources[0]!.text = [hours, service, "Contact us at name@workshop.example."].join("\n")
  assert.deepEqual(claimSources(run, at), [])
  assert.deepEqual(claimSources(run, at, ["კონსულტანტის რჩევა"]).map(s => s.excerpt), [service])
  assert.deepEqual(claimSources(run, at, ["EVENING hours", "Contact"]).map(s => s.excerpt), [hours])
  p.sources.push({ ...p.sources[0]! })
  assert.deepEqual(claimSources(run, at, ["Evening hours"]), [])
})

test("rejects foreign or unsafe pages, private sources, and sensitive excerpts", () => {
  const run = fixture(), source = run.payload.basis.payload.sources[0]!
  for (const candidate of [null, "http://workshop.example/", "https://user:pass@workshop.example",
    "https://workshop.example.attacker.example", "https://deals.workshop.example", "https://workshop.example:9001",
    url + "?auth_token=value", url + "?code=value", url + "/%70rivate/abc", url + "/%zz", "file:///tmp/notes"]) {
    source.url = candidate
    assert.deepEqual(claimSources(run, at), [], candidate ?? "missing url")
  }
  source.url = url
  for (const key of ["founder", "correction"]) {
    source.key = run.payload.basis.payload.evidence[0]!.sourceKey = key
    assert.deepEqual(claimSources(run, at), [])
  }
  source.key = "s1"
  for (const text of ["Write to person@example.com", "Phone +995 555 12 34 56", "Account token=private", "Visit https://elsewhere.example"]) {
    source.text = text
    run.payload.basis.payload.evidence = [evidence(text)]
    assert.deepEqual(claimSources(run, at), [])
  }
})

test("expiry is exclusive at the earlier of 30 days and next Monday in Tbilisi", () => {
  const run = fixture(), source = run.payload.basis.payload.sources[0]!
  for (const invalid of ["", "2026-09-06", "2026-09-06T09:00:00", "2026-08-32T11:00:00Z", "2026-09-08T10:00:00Z"]) {
    source.capturedAt = invalid
    assert.deepEqual(claimSources(run, at), [])
  }
  source.capturedAt = "2026-08-10T11:00:00Z"
  assert.equal(claimSources(run, at)[0]?.validUntil, "2026-09-09T11:00:00.000Z")
  assert.deepEqual(claimSources(run, "2026-09-09T11:00:00Z"), [])
  source.capturedAt = capturedAt
  assert.deepEqual(claimSources(run, "2026-09-13T20:00:00Z"), [])
  assert.deepEqual(claimSources(run, "invalid"), [])
  run.payload.basis.confirmedAt = ""
  assert.deepEqual(claimSources(run, at), [])
})

test("an expired passage cannot reassign its reference to another excerpt", () => {
  const run = fixture(), p = run.payload.basis.payload
  p.sources.push({ ...p.sources[0]!, key: "s2", url: url + "/care", text: signal })
  p.sources[0]!.capturedAt = "2026-08-10T11:00:00Z"
  p.evidence.push({ ...evidence(signal, "e2"), sourceKey: "s2" })
  const before = claimSources(run, at)
  assert.equal(before.length, 2)
  assert.deepEqual(claimSources(run, "2026-09-10T11:00:00Z"), [before[1]])
})

test("query terms rank passages within a compact budget, and references are bound to the brand", () => {
  const run = fixture(), p = run.payload.basis.payload
  p.evidence = Array.from({ length: 25 }, (_, i) => evidence("Repair number " + i + " includes " + "stitching ".repeat(38) + "work.", "e" + i))
  p.sources[0]!.text = [...p.evidence.map(e => e.exactExcerpt), service].join(" ")
  const claims = ["ზომის შერჩევა"]
  const result = claimSources(run, at, claims)
  assert.equal(result[0]?.excerpt, service)
  assert.ok(result.length > 1 && result.length <= 10)
  assert.ok(result.map(s => s.excerpt).join("").length <= 3000)
  assert.notEqual(claimSources({ ...run, brandId: "other" }, at, claims)[0]?.ref, result[0]!.ref)
})

test("cited passages win ties and unrelated raw material never fills the budget", () => {
  const run = fixture(), p = run.payload.basis.payload
  const options = Array.from({ length: 10 }, (_, i) => "Leather treatment number " + i + ".")
  p.sources[0]!.text = [service, ...options, offer, signal].join("\n")
  assert.deepEqual(claimSources(run, at).map(s => s.excerpt), [offer])
  assert.deepEqual(claimSources(run, at, ["Leather"]).map(s => s.excerpt), [offer, ...options.slice(0, 3)])
  assert.deepEqual(claimSources(run, at, ["original patina"]).map(s => s.excerpt), [signal, offer])
})

test("separate claims get a first chance at context before a repeated theme fills all slots", () => {
  const run = fixture(), p = run.payload.basis.payload
  const claims = ["Leather bag restoration details", "კონსულტანტის რჩევა"]
  p.evidence = Array.from({ length: 18 }, (_, i) => evidence(claims[0] + " number " + i + ".", "e"+i))
  p.sources[0]!.text = [...p.evidence.map(e => e.exactExcerpt),service].join("\n")
  const found=claimSources(run, at, claims)
  assert.ok(found.some(s=>s.excerpt===service))
  assert.equal(found.length,10)
  assert.equal(new Set(found.map(s=>s.ref)).size,10)
  assert.ok(found.map(s=>s.excerpt).join("").length<=3000)
})

test("weekly refresh suppresses changed, unavailable and skipped pages without replacing proof or extending expiry", () => {
  const run = fixture(), p = run.payload.basis.payload
  const retained = url + "/care"
  p.sources.push({ ...p.sources[0]!, key: "s2", url: retained, text: signal })
  p.evidence.push({ ...evidence(signal, "e2"), sourceKey: "s2" })
  const before = claimSources(run, at)
  assert.equal(before.length, 2)
  for (const status of ["changed", "unavailable", "skipped"]) {
    run.payload.sourceRefresh = {
      checkedAt: at, unchanged: [retained],
      changed: status === "changed" ? [{ url, fields: ["text"], before: offer, after: "We now also repair belts." }] : [],
      unavailable: status === "unavailable" ? [url] : [], skipped: status === "skipped" ? 1 : 0,
    }
    assert.deepEqual(claimSources(run, at, ["repair leather bags", "repair belts"]), [before[1]])
  }
  run.payload.sourceRefresh!.checkedAt = "2026-09-09T10:00:00Z"
  assert.deepEqual(claimSources(run, at), [])
})
