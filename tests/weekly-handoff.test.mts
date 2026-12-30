import test from "node:test"
import assert from "node:assert/strict"
import { planningFixture } from "./weekly-planning-fixture"
import { advanceWeeklyPlanning, compilePlanningContext } from "../src/application/weekly-planning/advance"
import type { BrandModelCall } from "../src/infrastructure/models/brand-reasoning"

const goal = "მფლობელმა გადაწყვიტოს, ღირს თუ არა ოჯახში შემორჩენილი ნივთის აღდგენის განხილვა."
const focus = {primaryAudienceKey:"a1",secondaryAudienceKeys:[],rationale:"შეესაბამება მფლობელის მდგომარეობას."}
async function assigned() {
  const run = await planningFixture()
  run.payload.socialStrategy!.payload.proposal!.weeklyBrief = {
    goal, week:run.week, audience:"ნივთების მფლობელები",byChannel:[{channel:"facebook",audience:"კერძო კოლექციონერები"}],
  }
  run.payload.priority = "პირადი მითითება მხოლოდ რედაქტორს"
  run.payload.revisionNote = "დამკვეთის მეორე შენიშვნა"
  return run
}
test("weekly handoff admits reference links only and preserves the exact goal and channel audiences", async()=>{
  const run=await assigned()
  const before=structuredClone(run)
  const result=await advanceWeeklyPlanning(run,async <T,>(call:BrandModelCall)=>{
    assert.equal(call.version,"audience-link-v1")
    assert.deepEqual(Object.keys(call.schema.properties!),["focus"])
    const input=JSON.stringify(call.input)
    for(const note of [run.payload.priority,run.payload.revisionNote,"availableCredits","videoCredits"])assert.ok(!input.includes(note))
    assert.ok(input.includes("კერძო კოლექციონერები"))
    for(const bad of [{focus,weeklyGoal:"გადაწერა"},{focus,directions:[]},{focus:{...focus,primaryAudienceKey:"a98"}},
      {focus:{...focus,secondaryAudienceKeys:["a1"]}},{focus:{...focus,rationale:run.payload.priority}}])
      assert.ok(call.validate!(bad).length)
    assert.deepEqual(call.validate!({focus}),[])
    return {focus} as T
  })
  assert.deepEqual(run,before)
  assert.equal(result.step,"ready")
  assert.equal(result.payload.plan!.objective.objective,goal)
  assert.deepEqual(result.payload.directions.map(d=>d.direction),[goal])
  assert.deepEqual(result.payload.adaptation.map(a=>a.contentDirectionKey),["d1"])
  assert.equal(result.payload.plan!.contentDirections[0]!.audienceDirection.primaryAudience.id,run.payload.basis.payload.hypotheses[0]!.id)
  assert.deepEqual(result.payload.socialStrategy!.payload.proposal!.weeklyBrief,run.payload.socialStrategy!.payload.proposal!.weeklyBrief)
  await assert.rejects(advanceWeeklyPlanning(run,async<T,>()=>({focus,weeklyGoal:goal} as T)),/Invalid weekly handoff/)
})
test("a new week gets one audience outcome from the director without mutating the original strategy",async()=>{
  const run=await assigned()
  run.week="2026-09-14"
  const before=structuredClone(run)
  const next="მფლობელს გაუჩნდეს კონკრეტული წარმოდგენა თავისი ნივთის აღდგენის შესაძლებლობაზე."
  const result=await advanceWeeklyPlanning(run,async<T,>(call:BrandModelCall)=>{
    assert.equal(call.version,"director-week-rollover-v1")
    assert.match(call.prompt,/strategic director/)
    const input=JSON.stringify(call.input)
    for(const privateValue of [goal,run.payload.priority,run.payload.revisionNote])assert.ok(!input.includes(privateValue))
    assert.ok(call.validate!({focus}).length)
    assert.ok(call.validate!({focus,weeklyGoal:"პირველი\nმეორე"}).length)
    assert.deepEqual(call.validate!({focus,weeklyGoal:next}),[])
    return {focus,weeklyGoal:next} as T
  })
  assert.deepEqual(run,before)
  assert.equal(result.payload.objective?.objective,next)
  assert.deepEqual(compilePlanningContext({...run,...result}).weeklyBrief,
    {...before.payload.socialStrategy!.payload.proposal!.weeklyBrief!,week:run.week,goal:next})
})

test("replanning an ordered week renews only the goal and keeps dated owner corrections with the director", async () => {
  const run = await assigned()
  run.week = "2026-12-28"
  run.payload.plannedOn = "2026-12-30"
  run.payload.focus = focus
  const proposal = run.payload.socialStrategy!.payload.proposal!
  const brief = proposal.weeklyBrief = {...proposal.weeklyBrief!, week: run.week, goal: ""}
  proposal.plan.contentRoles = ["private prior tactic"]
  const statement = "ახალი შეკვეთების მიღებას მხოლოდ 15 იანვარს განვაახლებთ."
  const receivedAt = "2026-12-28T12:41:00.000Z"
  const claim = {...run, directorClarifications: [{ source: "owner" as const, statement, receivedAt }]}
  const before = structuredClone(claim)
  const weeklyGoal = "მფლობელმა გადაწყვიტოს, ღირს თუ არა მისთვის აღდგენის მოლოდინი."
  let calls = 0
  const next = await advanceWeeklyPlanning(claim, async <T,>(call: BrandModelCall) => {
    calls++
    assert.equal(call.version, "director-week-replan-v1")
    assert.deepEqual(Object.keys(call.schema.properties!), ["weeklyGoal"])
    assert.match(call.prompt, /effective dates/)
    const input = call.input as { week: {startsOn:string; plannedOn:string}; assigned: unknown; ownerClarifications: unknown }
    assert.equal(input.week.startsOn, run.week)
    assert.equal(input.week.plannedOn, run.payload.plannedOn)
    assert.deepEqual(input.assigned, {audience: brief.audience, byChannel: brief.byChannel})
    assert.deepEqual(input.ownerClarifications, [{receivedAt, statement}])
    for (const hidden of [run.payload.priority, run.payload.revisionNote, "private prior tactic", goal])
      assert.ok(!JSON.stringify(input).includes(hidden))
    for (const invalid of [{weeklyGoal: statement}, {focus, weeklyGoal}, {weeklyGoal: "ა\nბ"}, {weeklyGoal, byChannel: []}])
      assert.ok(call.validate!(invalid).length)
    assert.deepEqual(call.validate!({weeklyGoal}), [])
    return {weeklyGoal} as T
  })
  assert.equal(calls, 1)
  assert.deepEqual(claim, before)
  assert.deepEqual(next.payload.focus, focus)
  assert.equal(next.payload.plan?.objective.objective, weeklyGoal)
  assert.deepEqual(next.payload.directions.map(d => d.direction), [weeklyGoal])
  assert.deepEqual(next.payload.socialStrategy?.payload.proposal?.weeklyBrief, {...brief, goal: weeklyGoal})
  assert.ok(!JSON.stringify(next).includes(statement))
  await assert.rejects(advanceWeeklyPlanning(run, async () => assert.fail("missing private context")), /director context/)
  await assert.rejects(advanceWeeklyPlanning(claim, async <T,>() => ({weeklyGoal: statement} as T)), /Invalid weekly replan/)
})
