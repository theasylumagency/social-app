import test from "node:test"
import assert from "node:assert/strict"
import {
  advanceTeam, finishTeam, holdForCorrection, pendingTeamTasks, performTeamTask, startTeam, type TeamContext,
} from "../src/application/weekly-planning/team"
import type { CreativeInput } from "../src/blueprints/social/creative/model"
import type { TeamStage, TeamWork } from "../src/blueprints/social/creative/team"
import { IDEA_CHECKS } from "../src/blueprints/social/ideas"
import { emptyPosts } from "../src/blueprints/social/weekly-planning/posts"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"

const ctx: TeamContext = {
  brandId: "test", week: "2026-12-21",
  objective: { objective: "გვერდის დათვალიერება", rationale: "სახელოსნოს გაცნობა", deliberateOmissions: ["გაყიდვა"] },
  directions: [{ direction: "ხელობის ერთი დეტალი", purpose: "ინტერესი", rationale: "მუშაობის პროცესის ჩვენება" }],
}
const input: CreativeInput = {
  business: "ხის სახელოსნო", platforms: ["facebook"],
  audiences: [{ name: "მეპატრონე", situation: "ძველ სკამზე ნაკაწრი შენიშნა" }],
}
const job = { directionKey: "d1", purpose: "interest", reaction: "მეორე ამბავიც წაიკითხოს",
  signal: "გვერდის ნახვები 24 საათში წინა კვირასთან შედარებით" }
const brief = { c1: { ...job, subject: "s1" } }
const observer = { details: ["სკამის ფიცარზე ლაქი ცერის ადგილას გამქრალა"] }
const associator = { details: ["ხელისგულის რუკა"] }
const director = { concept: "ექსკურსიამძღოლი მოგზაურებს ძველი სკამის სახელურზე გზას უჩვენებს.", followUp: null }
const check = { checks: [...IDEA_CHECKS], findings: [], claims: [] }
const blocked = { ...check, findings: [{ component: "frame", reason: "privacy",
  note: "ჩანს მფლობელის ტელეფონის ნომერი", fix: "ნომერი კადრს მიღმა დარჩეს" }] }
const repair = { concept: "ექსკურსიამძღოლი თითით მიჰყვება ხელის კვალს. კადრში მხოლოდ ხე და ხელი ჩანს.", followUp: null }

function batch(count = 1) {
  const payload = emptyPosts()
  payload.channelPlan = { channels: [{ channel: "facebook", count, role: "გაცნობა", reason: "ინტერესი", omissionReason: null }] }
  return payload
}
const response = (reply: unknown, inspect?: (call: BrandModelCall) => void): BrandReasoner =>
  async <T,>(call: BrandModelCall) => {
    inspect?.(call)
    return structuredClone(reply) as T
  }

async function wave(work: TeamWork, answers: Partial<Record<TeamStage, unknown>>,
  inspect?: (stage: TeamStage, call: BrandModelCall) => void) {
  return advanceTeam(work, ctx, stage => {
    assert.ok(Object.hasOwn(answers, stage), "unexpected call to " + stage)
    return response(answers[stage], call => inspect?.(stage, call))
  }, async id => !Object.hasOwn(work.records, id))
}

async function withConcept(take: unknown = director) {
  const work = startTeam(input, batch())
  await wave(work, { brief })
  await wave(work, { observer, associator })
  await wave(work, { director: take })
  return work
}

test("a single commission reaches the bank intact without a pitch contest or sales requirement", async () => {
  const payload = batch()
  const work = startTeam(input, payload)
  assert.throws(() => finishTeam(work, payload))
  assert.equal(await wave(work, { brief }), false)
  assert.deepEqual(pendingTeamTasks(work).map(t => t.stage), ["observer", "associator"])
  await wave(work, { observer, associator }, (_, call) => {
    const data = call.input as Record<string, unknown>
    assert.deepEqual(data.situation, input.audiences[0])
    for (const key of ["commission", "observer", "associator", "optionalReflection", "objective", "records"])
      assert.ok(!(key in data))
  })
  await wave(work, { director }, (_, call) => {
    const data = call.input as Record<string, unknown>
    assert.deepEqual(data.observer, observer)
    assert.deepEqual(data.associator, associator)
    assert.deepEqual(data.commission, { purpose: job.purpose, reaction: job.reaction, channel: "facebook" })
  })
  assert.equal(await wave(work, { check }, (_, call) => {
    const data = call.input as Record<string, unknown>
    assert.equal(data.concept, director.concept)
    assert.ok(!("observer" in data || "associator" in data))
    assert.ok(call.validate!({ ...check, score: 0 }).length)
    assert.ok(call.validate!({ ...check, checks: IDEA_CHECKS.slice(1) }).length)
  }), true)
  finishTeam(work, payload)
  assert.equal(payload.creative?.mode, "directed")
  assert.equal(payload.creative?.directions[0]?.coreThought, director.concept)
  assert.equal(payload.creative?.directions[0]?.situationIndex, 0)
  assert.equal(payload.ideaBank?.[0]?.components.measurement, job.signal)
  assert.equal(payload.ideaBank?.[0]?.components.cta, null)
  assert.equal(payload.ideaBank?.[0]?.verdict.state, "approved")
  assert.equal(payload.ideaBank?.[0]?.raw, director.concept)
  assert.equal(payload.f1, undefined)
  assert.equal(payload.outline, null)
  assert.throws(() => finishTeam(work, payload))
})

test("a failed sibling or lost lease leaves only missing replies to resume", async () => {
  const work = startTeam(input, batch())
  await wave(work, { brief })
  const stored = structuredClone(work)
  await assert.rejects(advanceTeam(work, ctx, stage => stage === "observer" ? response(observer) :
    async () => { throw Error("transient model failure") }, async (id, value) => {
    stored.records[id] = value
    return true
  }), /transient model failure/)
  const resumed: TeamWork = JSON.parse(JSON.stringify(stored))
  assert.deepEqual(pendingTeamTasks(resumed), [{ stage: "associator", key: "c1" }])
  await assert.rejects(advanceTeam(resumed, ctx, () => response(associator), async () => false), /MODEL_LOST_LEASE/)
  assert.equal(resumed.records["associator:c1"], undefined)
  await wave(resumed, { associator }, (_, call) => {
    assert.ok(!JSON.stringify(call.input).includes(observer.details[0]!))
  })
  assert.deepEqual(resumed.records["observer:c1"], observer)
  assert.deepEqual(pendingTeamTasks(resumed), [{ stage: "director", key: "c1" }])
})

test("one question goes to its author only and the first draft survives", async () => {
  const followUp = { role: "associator", question: "ამ რუკაზე კიდევ რას ხედავ?" }
  const draft = { ...director, followUp }
  const work = await withConcept(draft)
  const more = { details: ["ქალაქის ძველი გალავანი"] }
  await wave(work, { more }, (_, call) => {
    const data = call.input as Record<string, unknown>
    assert.deepEqual(data.followUp, { own: associator, question: followUp.question })
    assert.ok(!JSON.stringify(data).includes(observer.details[0]!))
  })
  await assert.rejects(wave(work, { finish: draft }), /MODEL_CONTRACT/)
  await wave(work, { finish: repair }, (_, call) => {
    const data = call.input as Record<string, unknown>
    assert.deepEqual(data.draft, draft)
    assert.deepEqual(data.additionalDetails, more)
  })
  await wave(work, { check })
  const payload = batch()
  finishTeam(work, payload)
  assert.deepEqual(work.records["director:c1"], draft)
  assert.equal(payload.ideaBank?.[0]?.raw, repair.concept)
})

test("production needs and unproven claims stay conditional and invented verification fails", async () => {
  const work = await withConcept()
  const claim = { text: "ერთ დღეში მზადდება", type: "delivery", kind: "explicit", evidenceRef: null }
  await assert.rejects(wave(work, { check: { ...check, claims: [{ ...claim, evidenceRef: "forged" }] } }), /MODEL_CONTRACT/)
  assert.equal(await wave(work, { check: { ...check, claims: [claim], findings: [
    { component: "frame", reason: "production_check", note: "საჭიროა გადაღების ნებართვა", fix: null },
  ] } }), true)
  const payload = batch()
  finishTeam(work, payload)
  const row = payload.ideaBank![0]!
  assert.equal(row.verdict.state, "conditional")
  assert.equal(row.components.claims[0]?.verification, "unverified")
  assert.deepEqual(row.verdict.unlock.map(item => item.type).sort(), ["fact_verified", "review"])
  assert.equal(row.raw, director.concept)
})

test("a concrete hard finding returns to the director and requires a fresh independent check", async () => {
  for (const recheck of [check, blocked]) {
    const work = await withConcept()
    assert.equal(await wave(work, { check: blocked }), false)
    assert.equal(await wave(work, { repair }, (_, call) => {
      const data = call.input as Record<string, unknown>
      assert.equal(data.original, director.concept)
      assert.deepEqual(data.issues, blocked.findings)
    }), false)
    const payload = batch()
    assert.throws(() => finishTeam(work, payload))
    await wave(work, { recheck }, (_, call) => assert.equal((call.input as { concept: string }).concept, repair.concept))
    if (recheck === blocked) {
      assert.throws(() => finishTeam(work, payload))
      assert.equal(payload.ideaBank, undefined)
      assert.equal(payload.creative, undefined)
      assert.ok(holdForCorrection(work))
      assert.equal(work.previousRepairs?.c1?.[0]?.take.concept, repair.concept)
      assert.deepEqual(pendingTeamTasks(work), [{ stage: "repair", key: "c1" }])
      await wave(work, { repair }, (_, call) => {
        assert.equal((call.input as {original:string}).original, repair.concept)
      })
      await wave(work, { recheck: check })
      assert.equal(holdForCorrection(work), false)
      finishTeam(work, batch())
    } else {
      finishTeam(work, payload)
      assert.equal(payload.ideaBank?.[0]?.raw, repair.concept)
      assert.equal(payload.ideaBank?.[0]?.verdict.state, "approved")
    }
  }
})

test("without an audience the brand can be explored without inventing a situation", async () => {
  const payload = batch()
  const work = startTeam({ ...input, audiences: [] }, payload)
  await assert.rejects(wave(work, { brief }), /MODEL_CONTRACT/)
  await wave(work, { brief: { c1: { ...job, subject: "brand" } } })
  await wave(work, { observer, associator }, (_, call) =>
    assert.deepEqual((call.input as { situation: unknown }).situation, { business: input.business }))
  await wave(work, { director })
  await wave(work, { check })
  finishTeam(work, payload)
  assert.equal(payload.creative?.directions[0]?.situationIndex, undefined)
})

test("no new work for empty cadence, legacy batches, invalid briefs or out-of-order calls", async () => {
  assert.throws(() => startTeam(input, batch(0)))
  assert.throws(() => startTeam(input, { ...batch(), situationWork: { input, results: {} } }))
  const work = startTeam(input, batch())
  await assert.rejects(performTeamTask(work, { stage: "director", key: "c1" }, ctx, response(director)), /Out-of-order/)
  for (const patch of [{ subject: "s2" }, { directionKey: "d2" }, { signal: "" }, { concept: "არ შეიძლება" }])
    await assert.rejects(wave(work, { brief: { c1: { ...brief.c1, ...patch } } }), /MODEL_CONTRACT/)
  await wave(work, { brief })
  await assert.rejects(wave(work, { observer: { details: ["წრე", " წრე  "] }, associator }), /MODEL_CONTRACT/)
  assert.equal(work.records["observer:c1"], undefined)
})

test("dedicated director configuration does not change the model for other roles", async () => {
  const { creativeTeamEnabled, teamModel } = await import("../src/infrastructure/models/runtime-policy")
  const config = { OPENAI_CREATIVE_MODEL: "details", OPENAI_CREATIVE_DIRECTOR_MODEL: "director",
    OPENAI_CREATIVE_CRITIC_MODEL: "editor", OPENAI_POST_PLANNER_MODEL: "planner" }
  assert.equal(creativeTeamEnabled(config), true)
  assert.equal(creativeTeamEnabled({ SOCIAL_CREATIVE_TEAM_ENABLED: "false" }), false)
  assert.equal(creativeTeamEnabled({ SOCIAL_CREATIVE_ENABLED: "false" }), false)
  for (const stage of ["observer","associator","more"] as const) assert.equal(teamModel(stage,config).model,"details")
  for (const stage of ["director","finish","repair"] as const) assert.equal(teamModel(stage,config).model,"director")
  assert.equal(teamModel("brief",config).model,"planner")
  assert.equal(teamModel("recheck",config).model,"editor")
})

test("director style changes only the director's instructions, not inputs, creative authority or checks", async () => {
  const capture = async (style: "original" | "bold" | "curious") => {
    const work = startTeam(input, batch(), style)
    const calls = new Map<TeamStage, BrandModelCall>()
    const remember = (stage: TeamStage, call: BrandModelCall) => { calls.set(stage, call) }
    await wave(work, {brief}, remember)
    await wave(work, {observer, associator}, remember)
    await wave(work, {director: {...director, followUp: {role:"observer", question:"რა შეამჩნიე?"}}}, remember)
    await wave(work, {more:observer}, remember)
    await wave(work, {finish:director}, remember)
    await wave(work, {check:blocked}, remember)
    await wave(work, {repair}, remember)
    await wave(work, {recheck:check}, remember)
    const payload = batch()
    finishTeam(work, payload)
    assert.equal(payload.ideaBank?.[0]?.raw, repair.concept)
    return calls
  }
  const base = await capture("original")
  const bold = await capture("bold")
  const curious = await capture("curious")
  const { curiosityDirection } = await import("../src/blueprints/social/creative/team")
  for (const [stage, a] of base) {
    const b = bold.get(stage)!
    const c = curious.get(stage)!
    assert.deepEqual(c.input, b.input)
    assert.deepEqual(c.schema, b.schema)
    assert.equal(c.step, b.step)
    assert.deepEqual(a.input, b.input)
    assert.deepEqual(a.schema, b.schema)
    if (["director","finish","repair"].includes(stage)) {
      assert.match(b.prompt, /იყავი ცოტა თავხედი/)
      assert.doesNotMatch(a.prompt, /იყავი ცოტა თავხედი/)
      assert.equal(a.version, "team-"+stage+"-v1")
      assert.equal(b.version, "team-"+stage+"-bold-v1")
      assert.equal(c.version, "team-"+stage+"-curious-v1")
      assert.equal(c.prompt.split(curiosityDirection).length, 2)
      assert.equal(c.prompt.replace(curiosityDirection+"\n", ""), b.prompt)
    } else {
      assert.equal(c.prompt,b.prompt)
      assert.equal(c.version,b.version)
      assert.equal(a.prompt,b.prompt)
      assert.equal(a.version,b.version)
    }
  }
})

test("changing configuration cannot change the voice of an existing week", async () => {
  const {creativeDirectorStyle} = await import("../src/infrastructure/models/runtime-policy")
  assert.equal(creativeDirectorStyle({}),"original")
  assert.equal(creativeDirectorStyle({SOCIAL_CREATIVE_DIRECTOR_STYLE:" Bold "}),"bold")
  assert.equal(creativeDirectorStyle({SOCIAL_CREATIVE_DIRECTOR_STYLE:" curious "}),"curious")
  assert.equal(creativeDirectorStyle({SOCIAL_CREATIVE_DIRECTOR_STYLE:"unknown"}),"original")
  const payload = batch()
  payload.team = startTeam(input, payload, "curious")
  assert.equal(startTeam(input, structuredClone(payload), "bold").directorStyle,"curious")
  payload.team = startTeam(input, batch(), "bold")
  assert.equal(startTeam(input, structuredClone(payload), "curious").directorStyle,"bold")
  assert.equal(startTeam(input, structuredClone(payload), "original").directorStyle,"bold")
  delete payload.team.directorStyle
  assert.equal(startTeam(input, structuredClone(payload), "bold").directorStyle,"original")
})

test("weekly editor passes the selected audience and commercial job through a saved team without turning a budget into a creative brief", async () => {
  const payload = batch()
  const commercial = {channel:"facebook" as const, offerOrReason:"სკამის შეკეთება", nextStepOrReview:"დაჯავშნა"}
  payload.channelPlan!.editorial = {
    audience:"სკამის პატრონი", reach:"შეთანხმებული გაზიარება", commercial,
    promotion:{channel:"facebook",budgetGel:42,rationale:"მცირე საცდელი ჯგუფი",timingAndReview:"მეორე დღეს"},
  }
  const work = JSON.parse(JSON.stringify(startTeam(input,payload))) as TeamWork
  await wave(work, {brief:{c1:{...brief.c1, purpose:"sale"}}}, (_,call)=>{
    const intent=(call.input as {weeklyIntent: unknown}).weeklyIntent
    assert.deepEqual(intent, { audience:"სკამის პატრონი", commercial, alreadyCovered:false })
    assert.doesNotMatch(JSON.stringify(call.input),/budgetGel|შეთანხმებული გაზიარება/)
  })
  await wave(work,{observer,associator},(_,call)=>{
    assert.doesNotMatch(JSON.stringify(call.input),/budgetGel|weeklyIntent|შეთანხმებული გაზიარება/)
  })
})

test("the brief sees retained opportunities, only the assigned direction reaches the creative director", async () => {
  const opportunity = { directionKey: "d1", anchor: "სკამის ნაკაწრი", occasionId: null, brandAndAudienceFit: "ხელოსნის არჩევანი", windowAndCostOfMissing: "ამ კვირაში", editorialReason: "ვაჩვენოთ აღდგენა" }
  const custom = { ...ctx, opportunities: [opportunity, { ...opportunity, directionKey: "d2", anchor: "სხვა დეტალი" }] }
  const work = startTeam(input, batch())
  const turn = (responses: Partial<Record<TeamStage, unknown>>, inspect: (call: BrandModelCall) => void) =>
    advanceTeam(work, custom, stage => response(responses[stage], inspect), async id => !Object.hasOwn(work.records, id))
  await turn({ brief }, call => assert.deepEqual((call.input as { opportunities: unknown }).opportunities, custom.opportunities))
  await turn({ observer, associator }, call => assert.ok(!Object.hasOwn(call.input as object, "suggestedOpportunities")))
  await turn({ director }, call => assert.deepEqual((call.input as { suggestedOpportunities: unknown }).suggestedOpportunities, [opportunity]))
})
