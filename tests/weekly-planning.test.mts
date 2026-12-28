import assert from "node:assert/strict"
import test from "node:test"
import { advanceWeeklyPlanning, compilePlanningContext } from "../src/application/weekly-planning/advance"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import { resolveAudienceLandscape } from "../src/blueprints/social/audience-resolution"
import type { FounderAudienceStance } from "../src/blueprints/social/audience"
import { planningFixture, completePlanningFixture, planningOutput, planningReasoner } from "./weekly-planning-fixture"
import type { BrandModelCall } from "../src/infrastructure/models/brand-reasoning"
import { validatePlanningProse } from "../src/blueprints/social/weekly-planning/validation"

test("reference keys are accepted for mapping but rejected in founder-facing Georgian prose", async () => {
  assert.deepEqual(validatePlanningProse({ primaryAudienceKey: "a1", brandGoalKeys: ["g1"], text: "აუდიტორიას შეფასების გზა ვაჩვენოთ" }, ["a1", "g1", "d1"]), [])
  assert.equal(validatePlanningProse({ checks: { voice: "a1-ის საჭიროება g1-ს ემსახურება" }, concerns: [{ message: "იხილეთ d1", directionKeys: ["d1"] }] }, ["a1", "g1", "d1"]).length, 2)
  const run = await planningFixture()
  await advanceWeeklyPlanning(run, async (call) => {
    const value = planningOutput(call) as { weeklyObjective: { rationale: string } }
    value.weeklyObjective.rationale = "ფოკუსი a1-ის პრობლემაზეა"
    assert.ok(call.validate!(value).some((error) => error.includes("opaque reference")))
    return planningReasoner()(call)
  })
})

test("weekly context carries confirmed selected goals, founder disagreement, envelope and honest absence of results", async () => {
  const run = await planningFixture()
  const p = run.payload.basis.payload
  const stance = { audienceHypothesisId: p.hypotheses[0]!.id, stance: "disagree", note: "ეს ჯგუფი იშვიათად მოდის", createdAt: p.hypotheses[0]!.createdAt, updatedAt: p.hypotheses[0]!.createdAt } as FounderAudienceStance
  p.feedback.stances = [stance]
  p.landscape = resolveAudienceLandscape({ brandId: p.landscape!.brandId, hypotheses: p.hypotheses, founderStances: p.feedback.stances, founderProvidedAudiences: [] }, p.landscape!.generatedAt)
  run.payload.priority = "გვკითხავენ, რა ფოტო გამოგვიგზავნონ"
  const context = compilePlanningContext(run)
  assert.equal(context.selectedBrandGoals.length, 1)
  assert.equal(context.selectedBrandGoals[0]!.title, run.payload.socialStrategy!.payload.proposal!.objective)
  assert.equal(context.audiences[0]!.influence, "limited")
  assert.equal(context.audiences[0]!.founderNote, stance.note)
  assert.equal(context.userPriority, run.payload.priority)
  assert.deepEqual(context.communicationEnvelope.framingRules, p.envelope!.framingRules)
  assert.deepEqual(context.recentResults, [])
  assert.deepEqual(context.eligibleProof, [])
  assert.equal(context.dataAvailability.priorPlansAreResults, false)
  assert.equal(context.strategyVersion?.id, run.payload.socialStrategy?.id)
})
test("one model call assembles a reviewable canonical week with application-owned references and dates", async () => {
  const run = await planningFixture()
  const original = structuredClone(run)
  const calls: BrandModelCall[] = []
  const ready = await completePlanningFixture(run, calls)
  assert.deepEqual(calls.map((c) => c.step), ["weekly_strategy"])
  assert.deepEqual(run, original)
  const plan = ready.payload.plan!
  assert.equal(plan.state, "awaitingReview")
  assert.equal(plan.startsOn, "2026-09-07")
  assert.equal(plan.endsOn, "2026-09-13")
  assert.equal(plan.communicationEnvelopeId, run.payload.basis.payload.envelope!.id)
  assert.deepEqual(plan.contentDirections.map((d) => d.order), [0, 1, 2])
  assert.equal(plan.contentDirections[0]?.audienceDirection.primaryAudience.id, run.payload.basis.payload.hypotheses[0]!.id)
  assert.equal(plan.experimentDecision.experiment, null)
  assert.equal(calls.length, 1)
  assert.deepEqual(ready.payload.basis, run.payload.basis)
})
test("unknown audiences, out-of-focus assignments and fabricated direction keys cannot be assembled", async () => {
  const ready = await completePlanningFixture(await planningFixture())
  type TestOutput = { focus: { primaryAudienceKey: string; secondaryAudienceKeys: string[] }; audienceDirections: { primaryAudienceKey: string; contentDirectionKey: string }[] }
  for (const [step, mutate] of [
    ["focus", (v: TestOutput) => { v.focus.primaryAudienceKey = "a99" }],
    ["focus", (v: TestOutput) => { v.focus.secondaryAudienceKeys = ["a1"] }],
    ["adaptation", (v: TestOutput) => { v.audienceDirections[0]!.primaryAudienceKey = "a99" }],
    ["adaptation", (v: TestOutput) => { v.audienceDirections[0]!.contentDirectionKey = "invented" }],
    ["adaptation", (v: TestOutput) => { v.audienceDirections.pop() }],
  ] as const) {
    await assert.rejects(() => advanceWeeklyPlanning({ ...ready, step }, async (call) => {
      const value = planningOutput(call) as TestOutput
      mutate(value)
      assert.ok(call.validate!(value).length)
      throw Error("rejected")
    }), /rejected/)
  }
})
test("nullable experiment fields reject malformed values and no-experiment cannot carry hidden experiment content", async () => {
  assert.ok(validateSchema({ injected: true }, { type: ["string", "null"] }).length)
  assert.deepEqual(validateSchema(null, { type: ["string", "null"] }), [])
  const ready = await completePlanningFixture(await planningFixture())
  await assert.rejects(() => advanceWeeklyPlanning({ ...ready, step: "experiment" }, async (call) => {
    const value = planningOutput(call) as { experimentDecision: { experiment: { hypothesis: string | null } } }
    value.experimentDecision.experiment.hypothesis = "Run an unrequested experiment"
    assert.ok(call.validate!(value).length)
    throw Error("rejected")
  }), /rejected/)
})
test("revision intent and previous plans remain intent, while a failed stage preserves completed decisions", async () => {
  const run = await planningFixture()
  run.payload.revisionNote = "ამ კვირაში ახსენი მხოლოდ შეფასების პირველი ნაბიჯი"
  run.payload.previousVersion = { week: run.week, objective: "Previous intention", directions: ["Old direction"], experiment: null }
  const objective = await advanceWeeklyPlanning(run, planningReasoner())
  const next = { ...run, ...objective, step: "objective" as const }
  const snapshot = structuredClone(next)
  await assert.rejects(() => advanceWeeklyPlanning(next, async (call) => {
    const context = call.input as ReturnType<typeof compilePlanningContext>
    assert.equal(context.revisionNote, run.payload.revisionNote)
    assert.equal(context.previousVersion?.objective, "Previous intention")
    assert.deepEqual(context.recentResults, [])
    throw Error("Temporary model failure")
  }), /Temporary model failure/)
  assert.deepEqual(next, snapshot)
})

test("a separately metered director opens the week before topics and only accepted opportunities reach planning", async () => {
  const run = await planningFixture()
  run.payload.founderPosts = true
  run.week = "2027-05-03"
  run.payload.plannedOn = "2027-05-04"
  const idea = { occasionId: null, anchor: "სკამის ძველი ბზარი", brandAndAudienceFit: "მფლობელს ხის აღდგენა აინტერესებს", windowAndCostOfMissing: "კვირის განმავლობაში" }
  const result = { assessment: "შერჩეული დეტალი ხელობას აჩვენებს.", proposals: [idea, { ...idea, anchor: "დაუმუშავებელი ვარიანტი" }] }
  const calls: string[] = []
  const first = await advanceWeeklyPlanning(run, async () => { throw Error("Premature editorial choice") }, undefined,
    async <T,>(call: BrandModelCall) => {
      calls.push(call.step)
      const ctx = call.input as ReturnType<typeof compilePlanningContext>
      assert.equal(ctx.weeklyObjective, null)
      assert.deepEqual(ctx.contentDirections, [])
      assert.equal(ctx.editorialDays[0]?.date, run.payload.plannedOn)
      assert.match(call.prompt, /creative director/)
      assert.match(call.prompt, /noDiscounts/)
      assert.ok(call.validate!({ ...result, proposals: [{ ...idea, occasionId: "invented" }] }).length)
      const real = ctx.editorialDays.flatMap(d => d.events)[0]!
      assert.deepEqual(call.validate!({ ...result, proposals: [{ ...idea, occasionId: real.id }] }), [])
      assert.deepEqual(validateSchema(result, call.schema), [])
      assert.deepEqual(call.validate!(result), [])
      return result as T
    })
  assert.equal(first.step, "focus")
  assert.equal(first.payload.plan, null)
  assert.equal(run.payload.creativeOpening, undefined)
  const resumed = { ...run, ...structuredClone(first) }
  const retryDirector = async () => { throw Error("Already paid for director") }
  await assert.rejects(advanceWeeklyPlanning(resumed, async () => { throw Error("editor failed") }, undefined, retryDirector), /editor failed/)
  assert.deepEqual(resumed.payload.creativeOpening, result)
  const ready = await advanceWeeklyPlanning(resumed, async <T,>(call: BrandModelCall) => {
    calls.push(call.step)
    assert.match(JSON.stringify(call.input), /დაუმუშავებელი ვარიანტი/)
    const used = { proposalKey: "o1", decision: "adapt", directionKey: "d1", reason: "ფოტოზე დეტალი გამოჩნდება." }
    const skipped = { proposalKey: "o2", decision: "omit", directionKey: null, reason: "იგივე ამოცანაა." }
    const valid = { ...planningOutput(call) as object, creativeChoices: [used, skipped] }
    assert.deepEqual(validateSchema(valid, call.schema), [])
    assert.deepEqual(call.validate!(valid), [])
    for (const choices of [[used], [used, used], [{ ...used, directionKey: "d99" }, skipped], [used, { ...skipped, directionKey: "d2" }]])
      assert.ok(call.validate!({ ...valid, creativeChoices: choices }).length)
    return valid as T
  }, undefined, retryDirector)
  assert.equal(ready.step, "ready")
  assert.deepEqual(calls, ["weekly_creative_opening", "weekly_strategy"])
  const planned = { ...run, ...ready }
  assert.equal(planned.payload.creativeChoices?.length, 2)
  const { channelPlanningContext } = await import("../src/application/weekly-planning/channel-plan")
  for (const ctx of [channelPlanningContext(planned), compilePlanningContext(planned)]) {
    assert.deepEqual(ctx.selectedOpportunities.map(p => p.anchor), [idea.anchor])
    assert.doesNotMatch(JSON.stringify(ctx), /დაუმუშავებელი ვარიანტი/)
  }
})

test("positive fixed cadence leaves themes open, muted and disabled plans skip the additional call", async () => {
  const run = await planningFixture()
  run.payload.founderPosts = true
  run.payload.cadence = { facebook: 1, instagram: 0 }
  const calls: BrandModelCall[] = []
  const ready = await completePlanningFixture(run, calls)
  assert.deepEqual(calls.map(c => c.step), ["weekly_creative_opening", "weekly_strategy"])
  assert.deepEqual((calls[0]!.input as { availableChannels: string[] }).availableChannels, ["facebook"])
  const { fixedChannelPlan } = await import("../src/application/weekly-planning/channel-plan")
  assert.deepEqual(fixedChannelPlan(ready)?.channels.map(c => c.count), [1, 0, 0])
  const direct = await advanceWeeklyPlanning(run, planningReasoner(), undefined, null)
  assert.equal(direct.step, "ready")
  assert.equal(direct.payload.creativeOpening, undefined)
  run.payload.cadence.facebook = 0
  const muted: BrandModelCall[] = []
  await completePlanningFixture(run, muted)
  assert.deepEqual(muted.map(c => c.step), ["weekly_strategy"])
  delete run.payload.cadence
  for (const channel of run.payload.socialStrategy!.payload.proposal!.channels) channel.action = "doNotUse"
  const disabled: BrandModelCall[] = []
  await completePlanningFixture(run, disabled)
  assert.deepEqual(disabled.map(c => c.step), ["weekly_strategy"])
})

test("the turn-of-year week reaches both planners without preselecting a response", async () => {
  const run = await planningFixture()
  run.payload.founderPosts = true
  run.week = run.payload.plannedOn = "2026-12-28"
  const calls: BrandModelCall[] = []
  const ready = await completePlanningFixture(run, calls)
  assert.deepEqual(calls.map(c => c.step), ["weekly_creative_opening", "weekly_strategy"])
  const { channelPlanningContext } = await import("../src/application/weekly-planning/channel-plan")
  const days = channelPlanningContext(ready).editorialDays
  for (const call of calls) {
    assert.deepEqual((call.input as ReturnType<typeof compilePlanningContext>).editorialDays, days)
    assert.doesNotMatch(call.prompt, /default to silence|new.year|bedoba|ახალი წ|ბედობა/i)
  }
  assert.deepEqual(days.flatMap(d => d.events.map(e => [d.date, e.id])), [
    ["2026-12-31", "new-year-eve-ge"], ["2027-01-01", "new-year"],
    ["2027-01-02", "bedoba"], ["2027-01-02", "new-year-second"],
  ])
  assert.doesNotMatch(JSON.stringify(days), /"default"|"ifRelevant"|"silence"|"congratulate"/)
  assert.equal(days[5]!.events.find(e => e.id === "bedoba")!.title, "ბედობა")
  assert.deepEqual(ready.payload.creativeOpening?.proposals, [])
})

test("the model calendar retains restrictions without vetoing a fitting idea", async () => {
  const { planningDays, CALENDAR_INSTRUCTIONS } = await import("../src/application/weekly-planning/idea-bank")
  const day = planningDays("2026-03-16")[6]!
  assert.equal(day.sensitive, true)
  assert.equal(day.noDiscounts, true)
  assert.ok(day.events.some(e => e.scope === "public_mourning" && e.commercialFit === "closed" && e.noGreeting && e.doNot.length))
  const community = planningDays("2027-01-04")[3]!.events.find(e => e.scope === "community")
  assert.equal(community?.noGreeting, true)
  assert.ok(Array.isArray(community?.regions))
  assert.doesNotMatch(CALENDAR_INSTRUCTIONS, /default to silence/i)
  assert.match(CALENDAR_INSTRUCTIONS, /Keep a selected occasion/)
  assert.match(CALENDAR_INSTRUCTIONS, /BOTH the audience and the business/)
  assert.match(CALENDAR_INSTRUCTIONS, /noDiscounts/)
})
