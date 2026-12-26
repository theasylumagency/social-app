import assert from "node:assert/strict"
import test from "node:test"
import {
  advanceTeam, declinedByDirector, finishTeam, pendingTeamTasks, resetDeclinedPair, startTeam, type TeamContext,
} from "../src/application/weekly-planning/team"
import type { CreativeInput } from "../src/blueprints/social/creative/model"
import type { Take, TeamStage, TeamWork } from "../src/blueprints/social/creative/team"
import { IDEA_CHECKS } from "../src/blueprints/social/ideas"
import { emptyPosts } from "../src/blueprints/social/weekly-planning/posts"
import type { BrandModelCall } from "../src/infrastructure/models/brand-reasoning"

const ctx: TeamContext = {
  brandId: "brand", week: "2026-12-28", objective: null,
  directions: [{ direction: "ერთი დეტალი", purpose: "ინტერესი", rationale: "როგორ მუშაობს ხელოსანი" }],
}
const input: CreativeInput = { business: "სახელოსნო", platforms: ["facebook"], audiences: [] }
const channel = { channel: "facebook", count: 1, role: "გაცნობა", reason: "ინტერესი", omissionReason: null } as const
const batch = () => ({ ...emptyPosts(), channelPlan: { channels: [{ ...channel }] } })
const job = { subject: "brand", directionKey: "d1", purpose: "interest",
  reaction: "მეორე ამბავიც წაიკითხოს", signal: "გვერდის ნახვები 24 საათში" }
const observer = { concept: "ხის სახელურზე თითის ანაბეჭდი დროთა განმავლობაში ჩნდება." }
const associator = { concept: "წლების მატებასთან ერთად სახელურს საკუთარი რუკა უჩნდება." }
const reason = "სახელურზე კვალი ინტერესს იწვევს."
const check = { checks: [...IDEA_CHECKS], findings: [], claims: [] }
const expectedBrief = { purpose: job.purpose, reaction: job.reaction, channel: "facebook" }

async function wave(work: TeamWork, replies: Partial<Record<TeamStage, unknown>>,
  inspect?: (stage: TeamStage, call: BrandModelCall) => void) {
  return advanceTeam(work, ctx, stage => async <T,>(call: BrandModelCall) => {
    assert.ok(Object.hasOwn(replies, stage), "unexpected call to " + stage)
    inspect?.(stage, call)
    return structuredClone(replies[stage]) as T
  }, async key => !Object.hasOwn(work.records, key))
}

async function contenders() {
  const work = startTeam(input, batch(), "curious", ctx)
  assert.equal(work.pilot?.c1?.arm, "pair")
  await wave(work, { brief: { c1: job } }, (_, call) => {
    assert.deepEqual((call.input as { slots: unknown }).slots, [{ key: "c1", channel: "facebook" }])
  })
  const prompts = new Set<string>()
  await wave(work, { observer, associator }, (_, call) => {
    const data = call.input as Record<string, unknown>
    assert.deepEqual(data.commission, expectedBrief)
    for (const key of ["observer", "associator", "pilot", "candidates", "records", "previous"]) assert.ok(!(key in data))
    prompts.add(call.prompt)
  })
  assert.equal(prompts.size, 2)
  return work
}

test("allocations balance each channel, rotate authors and reverse the starting arm weekly", () => {
  const payload = { ...batch(), channelPlan: { channels: (["facebook", "instagram", "linkedin"] as const)
    .map((name, i) => ({ ...channel, channel: name, count: 5 - i })) } }
  const work = startTeam(input, payload, "curious", ctx)
  assert.deepEqual(startTeam(input, payload, "curious", ctx).pilot, work.pilot)
  const next = startTeam(input, payload, "curious", { ...ctx, week: "2027-01-04" })
  for (const { key } of work.slots) assert.notEqual(work.pilot![key]!.arm, next.pilot![key]!.arm)
  for (const { channel, count } of payload.channelPlan.channels) {
    const pairs = work.slots.filter(s => s.channel === channel && work.pilot![s.key]!.arm === "pair")
    assert.ok(Math.abs(2 * pairs.length - count) <= 1)
  }
  const pairs = Object.values(work.pilot!).filter(arm => arm.arm === "pair")
  assert.equal(pairs.length, 6)
  assert.equal(pairs.filter(pair => pair.first === "observer").length, 3)
  const legacy = startTeam(input, payload)
  assert.equal(startTeam(input, { ...payload, team: legacy }, "curious", ctx).pilot, undefined)
})

test("the director sees anonymous concepts, never rewrites them and the check sees only the winner", async () => {
  for (const choice of ["A", "B", "both"] as const) {
    const work: TeamWork = JSON.parse(JSON.stringify(await contenders()))
    const candidates = { A: associator.concept, B: observer.concept }
    await assert.rejects(wave(work, { director: { choice, reason, concept: "rewrite" } }), /MODEL_CONTRACT/)
    await wave(work, { director: { choice, reason } }, (_, call) => {
      const data = call.input as Record<string, unknown>
      assert.deepEqual(data.candidates, candidates)
      assert.deepEqual(data.commission, expectedBrief)
      for (const key of ["observer", "associator", "pilot", "first", "records"]) assert.ok(!(key in data))
    })
    const selected = choice === "both" ? "A" : choice
    assert.deepEqual((work.records["director:c1"] as Take).selection, { choice, selected, reason })
    assert.equal(await wave(work, { check }, (_, call) => {
      const data = call.input as Record<string, unknown>
      assert.equal(data.concept, candidates[selected])
      for (const key of ["selection", "candidates", "pilot", "reason"]) assert.ok(!(key in data))
    }), true)
    const payload = batch()
    finishTeam(work, payload)
    assert.equal(payload.ideaBank![0]!.raw, candidates[selected])
    assert.equal(JSON.stringify(payload.creative).includes(reason), false)
    assert.equal(Object.keys(work.records).length, 5)
    const expanded = startTeam(input, { ...payload, team: work }, "bold", ctx)
    assert.equal(expanded.pilot?.c2?.arm, "synthesis")
    assert.deepEqual(expanded.pilot?.c1, work.pilot?.c1)
    assert.deepEqual(expanded.records, work.records)
  }
})

test("neither produces no check, automatic replacement or release, and an explicit retry preserves the evidence", async () => {
  const work = await contenders()
  assert.equal(await wave(work, { director: { choice: "neither", reason } }), true)
  assert.equal(declinedByDirector(work, "c1"), true)
  assert.deepEqual(pendingTeamTasks(work), [])
  assert.equal(Object.keys(work.records).length, 4)
  assert.equal(resetDeclinedPair(work, "c1"), true)
  assert.equal(resetDeclinedPair(work, "c1"), false)
  const saved: TeamWork = JSON.parse(JSON.stringify(work))
  assert.deepEqual(saved.previousPairs!.c1![0]!.director.selection, { choice: "neither", selected: null, reason })
  assert.deepEqual(pendingTeamTasks(saved).map(t => t.stage), ["observer", "associator"])
  await wave(saved, { observer, associator }, (stage, call) => {
    const data = call.input as Record<string, unknown>
    assert.deepEqual(data.previous, stage === "observer" ? observer : associator)
    assert.ok(!JSON.stringify(data).includes(stage === "observer" ? associator.concept : observer.concept))
  })
  await wave(saved, { director: { choice: "B", reason } })
  assert.equal(await wave(saved, { check }), true)
  assert.equal(declinedByDirector(saved, "c1"), false)
})

test("a hard defect in the chosen concept still requires a narrow repair and a fresh independent check", async () => {
  const work = await contenders()
  await wave(work, { director: { choice: "B", reason } })
  const findings = [{ component: "frame", reason: "privacy", note: "ჩანს ტელეფონის ნომერი", fix: "ნომერი კადრს მიღმა დარჩეს" }]
  assert.equal(await wave(work, { check: { ...check, findings } }), false)
  const repair = { concept: "ჩანს მხოლოდ ხის სახელური და თითის კვალი.", followUp: null }
  assert.equal(await wave(work, { repair }, (_, call) => {
    const data = call.input as Record<string, unknown>
    assert.deepEqual(data.issues, findings)
    assert.equal(data.original, observer.concept)
    assert.ok(!JSON.stringify(data).includes(associator.concept))
  }), false)
  assert.equal(await wave(work, { recheck: check }), true)
  const payload = batch()
  finishTeam(work, payload)
  assert.equal(payload.ideaBank![0]!.raw, repair.concept)
  assert.equal((work.records["director:c1"] as Take).concept, observer.concept)
})
