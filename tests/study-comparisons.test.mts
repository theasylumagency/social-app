import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import test from "node:test"
import { researchMarket } from "../src/application/short-study/steps"
import { emptyDiscovery } from "../src/blueprints/social/brand-discovery/model"
import { createBrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { validateStudy } from "../src/lib/brand/free-study"
import { revisePreview, studyIntake, validStudyPreview } from "../src/lib/brand/study-preview"
import { note, understanding } from "./brand-discovery-fixture"
import { provider } from "./short-study-fixture"

const base = { name: "Workshop", website: "https://workshop.ge/", notes: "" }
const hint = 'ტან ტანი "<სხვა>" https://invented.ge/?q=a+b&notes=x'

test("blank comparisons preserve legacy inputs, and a hint never substitutes for a business description", () => {
  assert.deepEqual(validateStudy(base), base)
  assert.deepEqual(validateStudy({ ...base, ownerComparisons: " \t " }), base)
  assert.deepEqual(validateStudy({ ...base, ownerComparisons: " " + hint + " " }), { ...base, ownerComparisons: hint })
  assert.equal(validateStudy({ ...base, website: "", ownerComparisons: hint }), null)
  for (const value of ["a".repeat(501), "a\nb", "a\0b", "\ud800"]) {
    assert.equal(validateStudy({ ...base, ownerComparisons: value }), null)
  }
})

test("changing an owner comparison refreshes the preview proof without reading another website", async t => {
  const old = process.env.BETTER_AUTH_SECRET
  process.env.BETTER_AUTH_SECRET = randomBytes(32).toString("hex")
  t.after(() => { if (old === undefined) delete process.env.BETTER_AUTH_SECRET; else process.env.BETTER_AUTH_SECRET = old })
  const response = await studyIntake("owner", base, undefined, async () => ({
    site: { name: base.name, url: base.website, contact: false, topics: [], description: note },
    title: base.name, image: null, icon: null,
  }))
  const review = await response.json()
  const input = { ...base, name: review.name }
  const updated = { ...input, ownerComparisons: hint }
  const form = new FormData()
  form.set("websiteVerified", "yes")
  form.set("preview", review.token)
  assert.ok(validStudyPreview("owner", input, form))
  assert.ok(!validStudyPreview("owner", updated, form))
  form.set("intakeToken", review.token)
  form.set("intakeName", review.name)
  form.set("preview", (await revisePreview("owner", updated, form).json()).token)
  assert.ok(validStudyPreview("owner", updated, form))
  assert.ok(!validStudyPreview("owner", { ...updated, ownerComparisons: "other" }, form))
  assert.ok(!validStudyPreview("owner", input, form))
})

test("a suggested comparison is separate JSON data, and an unvisited suggestion cannot become evidence", async () => {
  const payload = { ...emptyDiscovery({ website: base.website, notes: note, language: "ka" }), understanding }
  const requests: Parameters<typeof provider>[0] = []
  const reason = createBrandReasoner(async () => {}, { apiKey: "unused", model: "gpt-6.2-sol", fetch: provider(requests) })
  const now = new Date()
  await researchMarket(payload, reason, now)
  await researchMarket(payload, reason, now, "   ")
  const result = await researchMarket(payload, reason, now, hint)
  assert.equal(requests.length, 3)
  const plain = JSON.parse(requests[0]!.input)
  assert.ok(!("ownerComparisons" in plain))
  assert.equal(plain.notes, note)
  assert.deepEqual(JSON.parse(requests[1]!.input), plain)
  assert.deepEqual(JSON.parse(requests[2]!.input), { ...plain, ownerComparisons: hint })
  assert.equal(requests[2]!.instructions, requests[0]!.instructions)
  assert.deepEqual(result.competitors.map(c => c.name), ["Second Life"])
})
