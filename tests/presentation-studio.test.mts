import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Presentation } from "../src/app/cabinet/presentation"
import { advanceDiscovery } from "../src/application/brand-discovery/advance"
import { emptyDiscovery, planningDiscoveryPayload, type DiscoverySession } from "../src/blueprints/social/brand-discovery/model"
import { directPresentation, sourcePresentation, validatePresentation, type PresentationDraft } from "../src/blueprints/social/brand-discovery/presentation"
import { publicSourceUrl } from "../src/blueprints/social/brand-discovery/public-source-url"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { completeFixture, fixtureReasoner, note, understanding } from "./brand-discovery-fixture"

const at = "2026-09-06T10:00:00.000Z"
const initial = (): DiscoverySession => ({
  id: "fixture", ownerId: "owner", brandId: "workshop", revision: 3, status: "queued", step: "sources",
  payload: emptyDiscovery({ website: "", notes: note, language: "ka" }), error: null, updatedAt: at, leaseUntil: null,
})
const draft: PresentationDraft = {
  title: "რა რჩება შეკეთების შემდეგ?", lead: "სახელოსნო ფაქტურას ინარჩუნებს.", basis: "interpretation", refs: ["e2"],
  blocks: [{ kind: "portrait", title: "შეკეთება თუ გამოცვლა?", basis: "hypothesis", text: "გადაწყვეტილებაზე შეიძლება გავლენა ჰქონდეს ნივთის ისტორიას.", refs: ["e1"], rows: [] }],
}
function author(value: PresentationDraft, calls: BrandModelCall[] = []): BrandReasoner {
  return async <T,>(call: BrandModelCall) => {
    calls.push(call)
    assert.deepEqual(call.validate?.(value), [])
    return value as T
  }
}

test("the paid stage runs once, separate from the envelope and never for the short flow", async () => {
  const ready = await completeFixture(initial())
  assert.equal(ready.payload.presentation, undefined)
  const calls: BrandModelCall[] = []
  const deps = {
    reason: fixtureReasoner(), capture: async () => [], now: () => at,
    present: (p: DiscoverySession["payload"], rev: number, date: string) => directPresentation(p, rev, date, author(draft, calls)),
  }
  const checkpoint = await advanceDiscovery({ ...ready, step: "envelope" }, deps)
  assert.equal(checkpoint.step, "goals")
  assert.equal(calls.length, 0)
  const published = await advanceDiscovery({ ...ready, ...checkpoint }, deps)
  assert.equal(published.step, "ready")
  const doc = published.payload.presentation!
  assert.equal(doc.revision, 3)
  assert.equal(doc.origin, "director")
  assert.deepEqual(doc.questions, understanding.openQuestions)
  assert.deepEqual(doc.blocks, draft.blocks)
  assert.equal(planningDiscoveryPayload(published.payload).presentation, undefined)
  const html = renderToStaticMarkup(createElement(Presentation, { document: doc }))
  assert.match(html, /ვარაუდი/)
  assert.ok(!html.includes(note) && !html.includes(understanding.offers[0]!.exactExcerpt))
  await advanceDiscovery({ ...ready, ...published, step: "goals" }, deps)
  const updated = await advanceDiscovery({ ...ready, ...published, step: "profiles", revision: 4 }, deps)
  assert.equal(updated.payload.presentation, undefined)
  assert.equal(calls.length, 1)
  assert.equal(calls[0]!.step, "presentation")
  assert.doesNotMatch(JSON.stringify(calls[0]!.input), /"ownerId"|"brandId"|Brand-Materials|349/)
})

test("directors choose order and depth, exact quotes and links are supplied by the study", async () => {
  const { payload } = await completeFixture(initial())
  payload.sources[0]!.url = "https://workshop.example/repairs?utm_source=test"
  payload.marketReview = { checkedAt: at, local: [{ name: "Other", url: "https://peer.example/service", offer: "მომსახურება", price: null, contrast: "განსხვავება" }], international: [] }
  const long = "ქართულად დასრულებული წინადადება. ".repeat(80) + "ბოლო წინადადებაც სრულად ჩანს."
  const rows = [{ label: "სახელოსნო", text: "ტყავი", refs: ["e1"] }, { label: "სხვა", text: "მომსახურება", refs: ["local1"] }]
  const blocks: PresentationDraft["blocks"] = [
    { ...draft.blocks[0]!, kind: "quote", basis: "observation" },
    { ...draft.blocks[0]!, kind: "detail", text: long },
    { ...draft.blocks[0]!, kind: "comparison", rows },
    { ...draft.blocks[0]!, kind: "sequence", rows },
  ]
  const doc = await directPresentation(payload, 1, at, author({ ...draft, blocks }))
  const html = renderToStaticMarkup(createElement(Presentation, { document: doc }))
  for (const fragment of ["<blockquote>", understanding.offers[0]!.exactExcerpt, "https://workshop.example/repairs", "<table", "<ol", long, "peer.example"]) assert.ok(html.includes(fragment))
  assert.doesNotMatch(html, /utm_source|<script|<form/)
  assert.equal(doc.sources.length, 3)
  assert.ok(validatePresentation({ ...draft, refs: ["missing"] }, doc.sources).length)
  assert.ok(validatePresentation({ ...draft, lead: "https://bad.test/anything" }, doc.sources).length)
  assert.ok(validatePresentation({ ...draft, blocks: [{ ...blocks[2], rows: [] }] }, doc.sources).length)
  assert.ok(validatePresentation({ ...draft, publish: true }, doc.sources).length)
  assert.ok(validatePresentation({ ...draft, blocks: [{ ...blocks[0], kind: "script" }] }, doc.sources).length)
  assert.ok(validatePresentation({ ...draft, blocks: [{ ...blocks[0], refs: ["local1"] }] }, doc.sources).length)
})

test("owner notes stay private, unsafe links cannot render and unsupported quotes cannot be created", async () => {
  const { payload } = await completeFixture(initial())
  const doc = sourcePresentation(payload, 3, at)
  assert.equal(doc.origin, "research")
  assert.ok(validatePresentation({ ...draft, blocks: [{ ...draft.blocks[0], kind: "quote" }] }, doc.sources).length)
  assert.ok(doc.sources.every(s => s.url === null && !s.excerpt))
  for (const url of ["javascript:alert(1)", "https://secret@site.example", "http://localhost", "https://test.example/?access_token=secret", "http://127.0.0.1"]) assert.equal(publicSourceUrl(url), null)
  payload.evidence = []
  assert.equal((await directPresentation(payload, 3, at, async () => { throw Error("must not run") })).origin, "research")
})
