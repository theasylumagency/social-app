import assert from "node:assert/strict"
import test from "node:test"
import { advanceIdeaQueue, planningExploration, startIdeaQueue } from "../src/application/weekly-planning/idea-bank"
import { shortlistIdeas } from "../src/application/weekly-planning/shortlist"
import { creativeSituations } from "../src/blueprints/social/creative/model"
import { buildIdeaBank, IDEA_CHECKS, type IdeaReview } from "../src/blueprints/social/ideas"
import type { WeeklyChannelPlan } from "../src/blueprints/social/weekly-planning/channel-plan"
import { emptyPosts } from "../src/blueprints/social/weekly-planning/posts"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { creativeFixture, audienceResearchFixture } from "./creative-fixture"

const ctx = { brandId: "b1", week: "2026-12-21", at: "2026-12-21T09:00:00Z", strategy: { objective: "ინტერესი" } }
function plan(facebook: number, instagram = 0): WeeklyChannelPlan {
  return { channels: (["facebook", "instagram"] as const).map(channel => {
    const count = channel === "facebook" ? facebook : instagram
    return { channel, count, role: "გაცნობა", reason: "ამოცანა", omissionReason: count ? null : "შეჩერებულია" }
  }) }
}
const pick = (...keys: string[]) => ({ selected: keys.map(key => ({ key, reason: "შეკითხვის დასმის კონკრეტული მიზეზი" })) })
const answer = (value: unknown): BrandReasoner => async <T,>() => value as T
function assessment(key: string): IdeaReview {
  return {
    key, checks: [...IDEA_CHECKS], findings: [], signals: [], revisitOn: null,
    strategy: { priority: "use", purpose: "მოთხოვნის გარკვევა", rationale: "მკაფიო მიზანი" },
    components: { insight: null, product: null, moment: null, audience: null, frame: null, claims: [], cta: null, measurement: "მოთხოვნები კვირაში" },
    measurementScope: "campaign", insightBasis: null,
  }
}

test("all 114 raw candidates compete, two alternatives per placement can reach independent review", async () => {
  const creative = creativeFixture()
  creative.mode = "open"
  creative.input.audiences = Array.from({ length: 38 }, (_, i) => ({ name: "როლი " + i, situation: "მომენტი " + i }))
  creative.directions = Array.from({ length: 114 }, (_, i) => ({
    key: "c" + (i + 1), coreThought: "ჩანაფიქრი-" + (i + 1), platforms: ["facebook"], situationIndex: Math.floor(i / 3),
  }))
  const initial = startIdeaQueue(creative, ctx)
  const original = structuredClone(creative)
  const choose: BrandReasoner = async <T,>(call: BrandModelCall) => {
    assert.equal(call.step, "idea_shortlist")
    assert.match(call.prompt,/strategic director/)
    assert.doesNotMatch(call.prompt,/brand strategist/)
    assert.match(call.version,/^idea-shortlist-(?:v3|f1-v2)$/)
    const input = call.input as { directions: { key: string; situationIndex: number }[]; situations: unknown[]; limit: number }
    assert.equal(input.directions.length, 114)
    assert.equal(input.directions.find(d => d.key === "c114")!.situationIndex, 37)
    assert.equal(input.situations.length, 38)
    assert.equal(input.limit, 4)
    assert.deepEqual(call.validate!(pick("c114", "c1")), [])
    for (const invalid of [pick("c115"), pick("c1", "c1"), pick("c1", "c2", "c3", "c4", "c5"),
      { selected: [{ key: "c1", reason: " " }] }, { ...pick("c2"), approve: true }])
      assert.ok(call.validate!(invalid).length)
    return pick("c114", "c1") as T
  }
  const { queue, selected } = await shortlistIdeas(initial, creative, ctx, plan(1, 1), choose)
  assert.equal(initial.pending.length, 114)
  assert.deepEqual(selected.map(s => s.key), ["c114", "c1"])
  assert.deepEqual(queue.pending.map(d => d.key), ["c114", "c1"])
  assert.deepEqual(planningExploration({ ...emptyPosts(), creative }, ctx.at, ctx.brandId).candidates, [])
  const editor: BrandReasoner = async <T,>(call: BrandModelCall) => {
    assert.equal(call.step, "idea_review")
    const { directions } = call.input as { directions: { key: string; buyerHypothesis: unknown }[] }
    assert.deepEqual(directions.map(d => d.key), ["c114", "c1"])
    assert.deepEqual(directions[0]!.buyerHypothesis, creative.input.audiences[37])
    assert.ok(!JSON.stringify(call.input).includes("ჩანაფიქრი-86"))
    assert.ok(!JSON.stringify(call.input).includes(selected[0]!.reason))
    return { reviews: directions.map(d => assessment(d.key)) } as T
  }
  assert.equal(await advanceIdeaQueue(queue, creative, ctx, editor), true)
  assert.deepEqual(creative, original)
  const result = planningExploration({ ...emptyPosts(), creative, ideaBank: queue.reviewed }, ctx.at, ctx.brandId)
  assert.deepEqual(result.candidates.map(d => d.key), ["c114", "c1"])
  await assert.rejects(shortlistIdeas(queue, creative, ctx, plan(1), choose), /in progress/)
})

test("selection is optional, bounded and validated even if a provider adapter skips validation", async () => {
  const creative = creativeFixture()
  creative.mode = "open"
  creative.directions[1]!.coreThought = "  " + creative.directions[0]!.coreThought + " "
  const initial = startIdeaQueue(creative, ctx)
  const unavailable: BrandReasoner = async () => { throw Error("outage") }
  await assert.rejects(shortlistIdeas(initial, creative, ctx, plan(1), unavailable), /outage/)
  const partial = { ...initial, pending: initial.pending.slice(1) }
  await assert.rejects(shortlistIdeas(partial, creative, ctx, plan(1), unavailable), /Ambiguous/)
  for (const keys of [["c1", "c2"], ["c8"], ["c1", "c3", "c4"], ["c3", "c3"]])
    await assert.rejects(shortlistIdeas(initial, creative, ctx, plan(1), answer(pick(...keys))), /Invalid idea shortlist/)
  assert.equal(initial.pending.length, 4)
  const skipped = await shortlistIdeas(initial, creative, ctx, plan(1), answer(pick()))
  assert.equal(await advanceIdeaQueue(skipped.queue, creative, ctx, unavailable), true)
  assert.deepEqual(skipped.queue.reviewed, [])
  assert.deepEqual((await shortlistIdeas(initial, creative, ctx, plan(0), unavailable)).selected, [])
  creative.directions = []
  assert.deepEqual((await shortlistIdeas(startIdeaQueue(creative, ctx), creative, ctx, plan(3), unavailable)).selected, [])
})

test("mixed source hypotheses stay attached to the selected idea throughout adaptation and re-review", async () => {
  const creative = creativeFixture()
  creative.mode = "open"
  creative.input.audienceHypotheses = audienceResearchFixture().situations
  const situations = creativeSituations(creative.input)
  assert.deepEqual(situations.at(-1), creative.input.audiences[0])
  creative.directions[0]!.situationIndex = 1
  creative.directions[1]!.situationIndex = 2
  const { queue } = await shortlistIdeas(startIdeaQueue(creative, ctx), creative, ctx, plan(1), answer(pick("c1")))
  const calls: string[] = []
  const editor: BrandReasoner = async <T,>(call: BrandModelCall) => {
    calls.push(call.step)
    const { directions, candidates } = call.input as { directions?: {buyerHypothesis: unknown}[]; candidates: {buyerHypothesis: unknown}[] }
    assert.deepEqual((directions ?? candidates)[0]!.buyerHypothesis, situations[1])
    return (call.step === "idea_adaptation" ? { versions: [{ key: "c1", idea: "შეცვლილი ამბავი" }] }
      : calls.length === 1 ? { reviews: [{ ...assessment("c1"), findings: [{ reason: "timing", component: "moment", note: "სხვა დრო", fix: null }] }] }
      : { reviews: [assessment("vc1")] }) as T
  }
  for (let i = 0; i < 3; i++) assert.equal(await advanceIdeaQueue(queue, creative, ctx, editor), i === 2)
  assert.deepEqual(calls, ["idea_review", "idea_adaptation", "idea_review"])
  assert.equal(creative.directions.at(-1)?.situationIndex, 1)
})

test("only selected recalls enter the editor and a hard hold must change first", async () => {
  const creative = creativeFixture()
  creative.mode = "open"
  creative.directions = []
  const history = buildIdeaBank({
    ...ctx, at: "2026-12-01T09:00:00Z", explorationId: "previous",
    directions: [{ key: "c1", coreThought: "პირველი ამბავი" }, { key: "c2", coreThought: "მეორე ამბავი" }],
    reviews: [
      { ...assessment("c1"), revisitOn: ctx.week, findings: [{ reason: "privacy", component: "frame", note: "პირადი მონაცემი", fix: null }] },
      { ...assessment("c2"), revisitOn: ctx.week },
    ],
  })
  const initial = startIdeaQueue(creative, ctx, history)
  const hard = initial.transform![0]!.key
  const ready = initial.pending[0]!.key
  await assert.rejects(shortlistIdeas(initial, creative, { ...ctx, brandId: "other" }, plan(1), answer(pick(hard))), /Invalid review candidate/)
  const { queue } = await shortlistIdeas(initial, creative, ctx, plan(1), answer(pick(hard)))
  assert.equal(queue.pending.length, 0)
  assert.equal(queue.transform?.length, 1)
  assert.equal(await advanceIdeaQueue(queue, creative, ctx, async <T,>(call: BrandModelCall) => {
    assert.equal(call.step, "idea_adaptation")
    assert.ok(!JSON.stringify(call.input).includes("მეორე ამბავი"))
    return { versions: [{ key: hard, idea: history[0]!.raw }] } as T
  }), true)
  assert.equal(queue.reviewed.length, 0)
  const other = await shortlistIdeas(initial, creative, ctx, plan(1), answer(pick(ready)))
  assert.equal(other.queue.pending[0]?.prior?.id, history[1]!.id)
  assert.equal(other.queue.transform?.length, 0)
})
