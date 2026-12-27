import test from "node:test"
import assert from "node:assert/strict"
import { advanceTeam, finishTeam, pendingTeamTasks, startTeam, taskId, type TeamContext } from "../src/application/weekly-planning/team"
import type { CreativeInput } from "../src/blueprints/social/creative/model"
import type { Assignment, Slot, TeamStage, TeamWork } from "../src/blueprints/social/creative/team"
import { IDEA_CHECKS } from "../src/blueprints/social/ideas"
import { emptyPosts } from "../src/blueprints/social/weekly-planning/posts"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"

const ctx: TeamContext = {
  brandId: "workshop", week: "2026-12-21",
  objective: { objective: "სახელოსნოს გაცნობა", rationale: "ხელობის ჩვენება", deliberateOmissions: [] },
  directions: [{ direction: "სკამის აღდგენა", purpose: "ინტერესი", rationale: "მუშაობის პროცესის ჩვენება" }],
}
const input: CreativeInput = { business: "ხის სახელოსნო", platforms: ["facebook"], audiences: [] }
const job = (key: string): Assignment => ({ subject: "brand", directionKey: "d1", purpose: "interest",
  reaction: "დააკვირდეს დეტალს " + key, signal: "გვერდის ნახვები 24 საათში " + key })
const reload = (work: TeamWork): TeamWork => JSON.parse(JSON.stringify(work))

test("100 commissions survive a lease loss, resume in batches of 12 and reach the right creative roles", async () => {
  const payload = emptyPosts()
  payload.channelPlan = { channels: [{ channel: "facebook", count: 100, role: "გაცნობა", reason: "ინტერესი", omissionReason: null }] }
  let work = startTeam(input, payload)
  const expected: Slot[] = Array.from({ length: 100 }, (_, i) => ({ key: "c" + (i + 1), channel: "facebook" }))
  assert.deepEqual(work.slots, expected.slice(0, 12))
  const briefs: string[] = []
  for (let i = 0; i < expected.length; i += 12) {
    const group = expected.slice(i, i + 12)
    const id = "brief:" + group[0]!.key
    const response = (stage: TeamStage): BrandReasoner => async <T,>(call: BrandModelCall) => {
      assert.equal(stage, "brief")
      assert.deepEqual((call.input as { slots: Slot[] }).slots, group)
      return Object.fromEntries(group.map(({ key }) => [key, job(key)])) as T
    }
    assert.deepEqual(pendingTeamTasks(work).map(taskId), [id])
    if (i === 12) {
      await assert.rejects(advanceTeam(work, ctx, response, async () => false), /MODEL_LOST_LEASE/)
      work = reload(work)
      assert.deepEqual(pendingTeamTasks(work).map(taskId), [id])
      assert.deepEqual(Object.keys(work.records), ["brief:c1"])
    }
    const done = await advanceTeam(work, ctx, response, async saved => {
      assert.equal(saved, id)
      briefs.push(saved)
      return true
    })
    assert.equal(done, false)
    work = reload(work)
    assert.deepEqual(Object.keys(work.records), briefs)
    assert.deepEqual(work.slots, expected.slice(0, i + 24))
  }
  assert.deepEqual(work.slots, expected)
  assert.deepEqual(pendingTeamTasks(work).map(taskId), expected.flatMap(({ key }) => ["observer:" + key, "associator:" + key]))
  const mock = (stage: TeamStage): BrandReasoner => async <T,>(call: BrandModelCall) => {
    if (stage === "observer" || stage === "associator") return { details: ["ხის ზედაპირზე ნატერფალი"] } as T
    if (stage === "director") {
      const { commission } = call.input as { commission: { reaction: string } }
      return { concept: "სკამის სახელურის აღდგენა " + commission.reaction, followUp: null } as T
    }
    assert.equal(stage, "check")
    return { checks: [...IDEA_CHECKS], findings: [], claims: [] } as T
  }
  for (let i = 0; i < 400; i++) {
    if (await advanceTeam(work, ctx, mock, async id => !Object.hasOwn(work.records, id))) break
  }
  assert.deepEqual(pendingTeamTasks(work), [])
  finishTeam(work, payload)
  assert.deepEqual(payload.creative?.directions.map(d => d.coreThought),
    expected.map(({ key }) => "სკამის სახელურის აღდგენა " + job(key).reaction))
  assert.deepEqual(payload.ideaBank?.map(row => row.components.measurement), expected.map(({ key }) => job(key).signal))
})

test("a saved first brief can resume before the slot checkpoint without losing pilot assignments", async () => {
  const payload = emptyPosts()
  payload.channelPlan = { channels: [
    { channel: "facebook", count: 10, role: "გაცნობა", reason: "ინტერესი", omissionReason: null },
    { channel: "instagram", count: 6, role: "ამბავი", reason: "მაგალითი", omissionReason: null },
  ] }
  const initial = startTeam({ ...input, platforms: ["facebook", "instagram"] }, payload, "curious", ctx)
  const saved = reload(initial)
  // The worker persists each paid response first and the full batch in a separate write.
  saved.records["brief:c1"] = Object.fromEntries(initial.slots.map(({ key }) => [key, job(key)]))
  const work = reload(saved)
  const expected: Slot[] = Array.from({ length: 4 }, (_, i) => ({ key: "c" + (i + 13), channel: "instagram" }))
  const calls: string[] = []
  await advanceTeam(work, ctx, stage => async <T,>(call: BrandModelCall) => {
    assert.equal(stage, "brief")
    assert.deepEqual((call.input as { slots: Slot[] }).slots, expected)
    return Object.fromEntries(expected.map(({ key }) => [key, job(key)])) as T
  }, async id => { calls.push(id); return true })
  assert.deepEqual(calls, ["brief:c13"])
  assert.deepEqual(work.slots, [...initial.slots, ...expected])
  assert.equal(work.remaining, undefined)
  assert.deepEqual(Object.keys(work.pilot!), work.slots.map(slot => slot.key))
  for (const slot of initial.slots) assert.deepEqual(work.pilot![slot.key], initial.pilot![slot.key])
  assert.deepEqual(work.records["brief:c1"], saved.records["brief:c1"])
})
