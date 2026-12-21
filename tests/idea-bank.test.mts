import assert from "node:assert/strict"
import test from "node:test"
import {
  archiveIdea, bankAction, buildIdeaBank, IDEA_CHECKS, retrieveIdeas, plannableIdeas, usableIdeas, validateIdeaReviews,
  type ClaimEvidence, type IdeaReview,
} from "../src/blueprints/social/ideas"

const at = "2027-01-04T08:00:00Z"
const tomorrow = "2027-01-05T08:00:00Z"
const raw = "  ფანქრის ხმა…  "
const input = { brandId: "brand", explorationId: "first", at, directions: [{ key: "c1", coreThought: raw }] }
const review = (): IdeaReview => ({
  key: "c1",
  components: {
    insight: "ხმა მოგონებას აღვიძებს.", product: null, moment: null, audience: null,
    frame: "ხმა და სიჩუმე", claims: [], cta: null, measurement: "რამდენი მსმენელი გაგვიზიარებს მოგონებას ერთ კვირაში?",
  },
  insightBasis: "assumed", measurementScope: "campaign", checks: [...IDEA_CHECKS], findings: [],
  strategy: { priority: "use", purpose: "საუბრის დაწყება", rationale: "ხმის ამოცნობა მსმენელს ჩართვაში დაეხმარება." },
  signals: ["music"], revisitOn: null,
})
const proof: ClaimEvidence = {
  ref: "doc-1", brandId: "brand", type: "technical", text: "ჩანთას ახლავს სამაჯური.",
  source: "specification", result: "verified", verifiedAt: "2027-01-03T02:00:00Z", validUntil: tomorrow,
}
const withClaim = () => {
  const row = review()
  row.components.product = "ჩანთა A"
  row.components.claims.push({ kind: "implicit", text: proof.text, type: proof.type, evidenceRef: proof.ref })
  return row
}
const build = (row = review(), evidence: ClaimEvidence[] = []) => buildIdeaBank({ ...input, reviews: [row], evidence })[0]!

test("ideas retain raw fragments independently of downstream interpretation and structured output", () => {
  const row = review()
  const idea = build(row)
  row.components.frame = "changed"
  assert.equal(idea.raw, raw)
  assert.equal(idea.components.product, null)
  assert.equal(idea.components.frame, "ხმა და სიჩუმე")
  assert.equal(idea.verdict.state, "approved")
  assert.deepEqual(JSON.parse(JSON.stringify(idea)), idea)
  assert.deepEqual(usableIdeas([idea], at), [idea])
  assert.deepEqual(buildIdeaBank({ ...input, directions: [], reviews: [] }), [])
})

test("every key has one reviewed interpretation and model-supplied authority is rejected", () => {
  const row = review()
  assert.ok(validateIdeaReviews({ reviews: [row, row] }, ["c1", "c2"]).length)
  assert.ok(validateIdeaReviews({ reviews: [{ ...row, approved: true }] }, ["c1"]).length)
  assert.ok(validateIdeaReviews({ reviews: [{ ...row, revisitOn: "2027-02-29" }] }, ["c1"]).length)
  assert.ok(validateIdeaReviews({ reviews: [{ ...row, checks: ["claims"] }] }, ["c1"]).length)
  assert.ok(validateIdeaReviews({ reviews: [{ ...row, checks: [...row.checks, row.checks[0]] }] }, ["c1"]).length)
  assert.ok(validateIdeaReviews({ reviews: [{ ...row, measurementScope: null }] }, ["c1"]).length)
  assert.throws(() => buildIdeaBank({ ...input, reviews: [] }), /Missing direction/)
  assert.throws(() => buildIdeaBank({ ...input, at: "2027-02-30T15:00:00Z", reviews: [row] }), /timestamp/)
})

test("absence of findings cannot pass incomplete checks or substitute for measurement", () => {
  for (const check of IDEA_CHECKS) {
    const idea = build({ ...review(), checks: IDEA_CHECKS.filter(c => c !== check) })
    assert.equal(idea.verdict.state, "in_review")
    assert.deepEqual(idea.verdict.missing, [check])
    assert.deepEqual(usableIdeas([idea], at), [])
  }
  const row = review()
  row.measurementScope = null
  row.components.measurement = null
  assert.equal(build(row).verdict.findings[0]?.reason, "measurement_gap")
  row.strategy.priority = "reserve"
  const reserved = build(row)
  assert.equal(reserved.verdict.state, "approved")
  assert.deepEqual(usableIdeas([reserved], at), [])
})

test("a hard issue prevails without erasing strategic purpose, unresolved issues and salvage", () => {
  const row = withClaim()
  row.findings.push({ reason: "privacy", component: "frame", note: "ჩანს პირადი მონაცემები.", fix: "დაფარე მისამართი." })
  row.checks = []
  const idea = build(row)
  assert.equal(idea.verdict.state, "blocked")
  assert.equal(idea.strategy.priority, "use")
  assert.ok(idea.verdict.salvage.includes("insight"))
  assert.ok(!idea.verdict.salvage.includes("frame"))
  assert.ok(idea.verdict.unlock.some(c => c.type === "fact_verified"))
  assert.ok(idea.verdict.suggestedOps.includes("reframe"))
  assert.deepEqual(usableIdeas([idea], at), [])
})

test("a permission requirement comes from delegated authority", () => {
  const row = review()
  row.findings.push({ reason: "client_approval", component: "frame", note: "განსხვავებული ტონი", fix: null })
  assert.equal(build(row).verdict.state, "approved")
  assert.equal(build(row).verdict.ignored[0]?.reason, "client_approval")
  const idea = buildIdeaBank({ ...input, reviews: [review()], clientApprovalRequired: true })[0]!
  assert.equal(idea.verdict.state, "conditional")
  assert.equal(idea.verdict.unlock[0]?.type, "client_approval")
})

test("explicit and implicit claims require current, matching, brand-owned evidence", () => {
  for (const kind of ["explicit", "implicit"] as const) {
    const row = withClaim()
    row.components.claims[0]!.kind = kind
    for (const evidence of [[], [proof, proof], [{ ...proof, brandId: "other" }], [{ ...proof, source: "" }],
      [{ ...proof, type: "other" as const }], [{ ...proof, text: "unrelated" }], [{ ...proof, verifiedAt: tomorrow }],
      [{ ...proof, validUntil: "2027-02-31T01:00:00Z" }], [{ ...proof, validUntil: at }]]) {
      const idea = build(row, evidence)
      assert.equal(idea.verdict.state, "conditional")
      assert.equal(idea.verdict.findings[0]?.reason, "unverified_claim")
      assert.equal(idea.verdict.unlock[0]?.ref, idea.components.claims[0]?.id)
    }
    assert.equal(build(row, [{ ...proof, result: "false" }]).verdict.state, "blocked")
    const verified = build(row, [proof])
    assert.equal(usableIdeas([verified], at).length, 1)
    assert.equal(usableIdeas([verified], tomorrow).length, 0)
    assert.equal(bankAction(verified, { brandId: input.brandId, at: tomorrow }), "review")
  }
})

test("a principal transform allows dependent changes and invalidates inherited proof", () => {
  const parent = build(withClaim(), [proof])
  const updated = withClaim()
  updated.components.product = "ჩანთა B"
  updated.components.frame = "სხვა კადრი"
  updated.components.cta = "დაწვრილებით"
  const change = { ...input, explorationId: "second", directions: [{ ...input.directions[0]!, prior: parent, op: "swap_product" as const }],
    reviews: [updated], evidence: [proof] }
  const child = buildIdeaBank(change)[0]!
  assert.equal(child.version, 2)
  assert.equal(child.parentId, parent.id)
  assert.equal(child.origin.op, "swap_product")
  assert.deepEqual(child.changed, ["product", "frame", "cta"])
  assert.equal(child.verdict.state, "conditional")
  assert.equal(parent.verdict.state, "approved")
  assert.deepEqual(usableIdeas([parent, child], at), [])
  updated.components.claims[0]!.evidenceRef = "doc-2"
  const reverified = buildIdeaBank({ ...change, evidence: [{ ...proof, ref: "doc-2" }] })[0]!
  assert.equal(reverified.verdict.state, "approved")
  const branch = buildIdeaBank({ ...change, directions: [{ ...input.directions[0]!, inspiredBy: parent }] })[0]!
  assert.equal(branch.version, 1)
  assert.equal(branch.parentId, null)
  assert.equal(branch.inspiredBy, parent.id)
  assert.throws(() => buildIdeaBank({ ...change, brandId: "other" }), /ancestor/)
  assert.throws(() => buildIdeaBank({ ...change, explorationId: "first" }), /ancestor/)
})

test("retrieval is local-date aware and a trigger can only return a direction for fresh review", () => {
  const row = review()
  row.revisitOn = "2027-01-05"
  const prior = build(row)
  const before = { at: "2027-01-04T19:59:59Z", brandId: input.brandId }
  const due = { ...before, at: "2027-01-04T20:00:00Z" }
  assert.deepEqual(retrieveIdeas([prior], before), [])
  assert.equal(retrieveIdeas([prior], { ...before, signals: ["MUSIC"] }).length, 1)
  assert.deepEqual(retrieveIdeas([prior], { ...due, timeZone: "UTC" }), [])
  assert.deepEqual(retrieveIdeas([prior], { ...due, brandId: "other" }), [])
  assert.deepEqual(retrieveIdeas([prior], { ...due, usedIds: [prior.id] }), [])
  assert.deepEqual(retrieveIdeas([archiveIdea(prior, due.at)], due), [])
  const recalled = retrieveIdeas([prior], due)
  assert.equal(recalled[0]?.recall, "review")
  assert.deepEqual(usableIdeas(recalled, due.at), [])
  const next = buildIdeaBank({ ...input, at: due.at, explorationId: "next", reviews: [review()],
    directions: [{ ...input.directions[0]!, prior: recalled[0]! }] })[0]!
  assert.equal(next.origin.op, "recheck")
  assert.equal(usableIdeas([prior, next], due.at).length, 1)
  assert.deepEqual(retrieveIdeas([prior, next], due), [])
})

test("all conditions can prompt review and a missed deadline can prompt transformation", () => {
  const row = withClaim()
  row.findings.push({ component: "product", reason: "stock", note: "მარაგი ამოწურულია.", fix: null })
  row.revisitOn = "2027-01-06"
  const prior = build(row)
  const query = { brandId: "brand", at: tomorrow }
  assert.equal(bankAction(prior, { ...query, signals: ["stock"] }), "wait")
  const signals = prior.verdict.unlock.map(c => c.ref)
  const recalled = retrieveIdeas([prior], { ...query, signals })
  assert.equal(recalled[0]?.recall, "review")
  assert.equal(recalled[0]?.verdict.state, "conditional")
  assert.equal(bankAction(prior, { ...query, at: "2027-01-06T00:00:00Z" }), "transform")
  const hold = build({ ...review(), revisitOn: "2027-01-06",
    findings: [{ component: "product", reason: "budget", note: "საჭიროა ბიუჯეტი", fix: null }] })
  assert.equal(bankAction(hold, { ...query, at: "2027-01-06T00:00:00Z" }), "notify")
})

test("a missing production check holds an idea for preparation, an actual violation blocks it",()=>{
  const proposal = review()
  proposal.findings.push({component:"frame",reason:"production_check",note:"გადაღებამდე საჭიროა თანხმობა.",fix:"მოვიპოვოთ ნებართვა."})
  const idea = build(proposal)
  assert.equal(idea.verdict.state,"conditional")
  assert.equal(idea.verdict.unlock[0]?.check,"human")
  assert.deepEqual(usableIdeas([idea],at),[])
  proposal.findings.push({component:"frame",reason:"privacy",note:"ჩანს უნებართვოდ ნაჩვენები პირადი მონაცემი.",fix:"მოვაშოროთ."})
  assert.equal(build(proposal).verdict.state,"blocked")
})

test("planning admits reviewed provisional work while release and evidence checks stay strict", () => {
  const approved = build(withClaim(), [proof])
  const conditional = build(withClaim())
  const plan = (idea: typeof approved) => plannableIdeas([idea], at, input.brandId)
  assert.deepEqual(plan(conditional), [conditional])
  assert.deepEqual(usableIdeas([conditional], at), [])
  assert.deepEqual(plan(approved), [approved])
  assert.deepEqual(plannableIdeas([approved], tomorrow, input.brandId), [])
  assert.deepEqual(plannableIdeas([conditional], at, "another brand"), [])
  const stale = structuredClone(approved)
  stale.components.claims[0]!.text = "შეცვლილი დაპირება"
  assert.deepEqual(plan(stale), [])
  assert.deepEqual(plan(build(withClaim(), [{ ...proof, result: "false" }])), [])
  assert.deepEqual(plan(build({ ...review(), checks: [] })), [])
  assert.deepEqual(plan({ ...conditional, checks: [] }), [])
  assert.deepEqual(plan(archiveIdea(approved, at)), [])
  assert.deepEqual(plan({ ...approved, recall: "review" }), [])
  assert.deepEqual(plan({ ...conditional, strategy: { ...conditional.strategy, priority: "reserve" } }), [])
  const replacement = buildIdeaBank({ ...input, explorationId: "next", reviews: [{ ...review(), checks: [] }],
    directions: [{ ...input.directions[0]!, prior: approved }] })[0]!
  assert.deepEqual(plannableIdeas([approved, replacement], at, input.brandId), [])
})
