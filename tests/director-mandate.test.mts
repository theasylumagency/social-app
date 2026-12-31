import assert from "node:assert/strict"
import test from "node:test"
import { WEEKLY_GOAL_RULES, weeklyGoalIssues, type StrategyCouncil } from "../src/blueprints/social/strategy/council"
import { createBrandReasoner, type BrandModelRun } from "../src/infrastructure/models/brand-reasoning"
import { proposeDirectorRecommendation } from "../src/worker/social-strategy"
import { provider } from "./short-study-fixture"
import { strategyProposal } from "./social-strategy-fixture"

const week = "2026-09-07"
const active = ["facebook", "instagram"]
const audience = "ნივთის მფლობელები, რომლებიც შეკეთებას განიხილავენ."
const byChannel = active.map(channel => ({channel, audience:channel + " audience"}))
const weeklyGoal = "ნივთის მფლობელს სჯეროდეს, რომ სახელოსნოში შეფასება შეკეთების გადაწყვეტილებას გაუადვილებს."
const spend = "private recommendation"
const reviewWhen = "მომართვების შეფასების შემდეგ."
const statement = "ახალი მომსახურების შესახებ ჯერ არ ვსაუბრობთ."

function fixture(goal = weeklyGoal, revised = false, ownerStatements: readonly string[] = []) {
  const council: StrategyCouncil = revised ? {clarification:{parentRevision:1, notes:[
    {source:"owner", receivedAt:"2026-09-07T09:00:00Z", statement},
  ]}} : {}
  const plan = strategyProposal()
  plan.channels.forEach(row => { row.action = "continue" })
  const calls: Parameters<typeof provider>[0] = []
  const runs: BrandModelRun[] = []
  const opinion = {decision:"private opinion", basis:"context", tradeoff:"cost", reversibleTest:"test"}
  const reason = createBrandReasoner(async run => { runs.push(run) }, {
    singleAttempt:true, apiKey:"offline", fetch:provider(calls,{
      brand_strategist:() => opinion,
      independent_strategist:() => ({...opinion,decision:"alternate opinion"}),
      growth_strategist:() => ({audience,byChannel,pathway:"path",milestones:"time",trialSpend:"private trial",
        goalSpend:"private full",measurement:"private metric"}),
      independent_spend_review:() => ({weakPoint:"risk",lowerCost:"alternative"}),
      social_strategy:() => ({...plan,weeklyGoal:goal,spend,reviewWhen,...(revised ? {revisionSummary:"შეიცვალა ვადა."} : {})}),
    }),
  })
  let saves = 0
  const run = () => proposeDirectorRecommendation(reason, {context:{active,motion:{brief:"private production instructions"}}, active, council, sources:[], week,
    ownerStatements, checkpoint:async () => { saves++ }, ...(revised ? {previousProposal:plan, founderComment:statement} : {})})
  return {run, council, calls, runs, saves:() => saves}
}

test("one director decision preserves the growth audience and exposes only the weekly handoff", async () => {
  const f = fixture()
  const proposal = await f.run()
  assert.equal(f.saves(),4)
  assert.equal(f.calls.length,5)
  for (const call of f.calls) assert.doesNotMatch(call.input,/private production instructions/)
  assert.doesNotMatch(f.calls[1]!.input,/private opinion/)
  assert.match(f.calls[2]!.instructions,/own the choice of the social audience/)
  const director = f.calls.at(-1)!
  assert.equal(JSON.parse(director.input).week,week)
  assert.ok(director.instructions.includes(WEEKLY_GOAL_RULES))
  assert.match(director.instructions,/Treat colleagues as peers/)
  assert.doesNotMatch(director.instructions,/consider where video|Prefer a relevant partner/)
  assert.deepEqual(f.council.decision,{spend,reviewWhen})
  assert.deepEqual(proposal.weeklyBrief,{week,goal:weeklyGoal,audience,byChannel})
  assert.doesNotMatch(JSON.stringify(proposal),/private|weeklyGoal|reviewWhen/)
  f.council.growth!.byChannel[0]!.audience = "changed after recommendation"
  assert.deepEqual(proposal.weeklyBrief!.byChannel,byChannel)
})

test("revision reassesses the outcome and retains the private synthesis separately", async () => {
  const f = fixture(weeklyGoal,true)
  const proposal = await f.run()
  assert.equal(f.runs.at(-1)?.promptVersion,"strategic-director-revision-v2")
  assert.match(f.calls.at(-1)!.instructions,/recover its underlying purpose/)
  assert.equal(f.council.decision?.revisionSummary,"შეიცვალა ვადა.")
  assert.equal(proposal.weeklyBrief?.goal,weeklyGoal)
  assert.doesNotMatch(JSON.stringify(proposal),/revisionSummary|ახალი მომსახურების შესახებ/)
})

test("an invalid handoff never becomes a council decision", async () => {
  for (const goal of ["1. პირველი 2. მეორე", "ერთი\nორი", statement, "სარეკლამო ბიუჯეტი 80 ლარია."]) {
    const f = fixture(goal,true)
    await assert.rejects(f.run,/MODEL_CONTRACT/)
    assert.equal(f.council.decision,undefined)
  }
  assert.deepEqual(weeklyGoalIssues("მყიდველმა იცოდეს, რომ მომსახურება მის ბიუჯეტს შეესაბამება."),[])
  assert.ok(weeklyGoalIssues("  ").length)
})

test("private quote checks do not introduce a previous proposal or an extra director instruction", async () => {
  const f = fixture(statement,false,[statement])
  await assert.rejects(f.run,/MODEL_CONTRACT/)
  assert.equal(f.runs.at(-1)?.promptVersion,"strategic-director-v2")
  for (const call of f.calls) assert.ok(!call.input.includes(statement))
  assert.equal(f.council.decision,undefined)
})

test("a fresh assessment preserves dated owner facts without suggesting a previous solution",async()=>{
  const f=fixture()
  f.council.clarification={parentRevision:1,freshAssessment:true,notes:[
    {source:"owner",receivedAt:"2026-09-07T09:00:00Z",statement:"15 იანვარს ვიხსნებით."}
  ]}
  await f.run()
  assert.equal(f.runs.at(-1)?.promptVersion,"strategic-director-fresh-v1")
  assert.match(f.calls[0]!.input,/15 იანვარს/)
  assert.match(f.calls.at(-1)!.input,/15 იანვარს/)
  assert.doesNotMatch(f.calls.at(-1)!.instructions,/Review the previous proposal/)
  assert.equal(f.council.decision?.revisionSummary,undefined)
  const mixed=fixture(weeklyGoal,true)
  mixed.council.clarification!.freshAssessment=true
  await assert.rejects(mixed.run,/Mixed strategy inputs/)
  assert.equal(mixed.calls.length,0)
})
