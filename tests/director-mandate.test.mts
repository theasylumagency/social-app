import assert from "node:assert/strict"
import test from "node:test"
import { brandStrategistCall, independentFacts, WEEKLY_GOAL_RULES, weeklyGoalIssues, type StrategyCouncil } from "../src/blueprints/social/strategy/council"
import { regularFeedPilot, regularFeedQuestion } from "../src/blueprints/social/regular-feed"
import type { BrandMemory } from "../src/blueprints/social/strategy/model"
import { emptyDiscovery } from "../src/blueprints/social/brand-discovery/model"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import { createBrandReasoner, type BrandModelRun } from "../src/infrastructure/models/brand-reasoning"
import { proposeDirectorRecommendation, strategyCall } from "../src/worker/social-strategy"
import { understanding } from "./brand-discovery-fixture"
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
const memory: BrandMemory = {
  audience, moment:"როცა პატრონი გადაწყვეტს, შეაკეთოს თუ შეცვალოს ჩანთა.", desiredFeeling:"სიმშვიდე არჩევანის წინ.",
  reason:"წინასწარი შეფასება ფოტოს მიხედვით ადამიანს არჩევანისთვის დროს უტოვებს.",
  voice:"ჯერ ავხსნათ, რისი დანახვა შეიძლება ფოტოზე. შედეგს წინასწარ ნუ დავპირდებით.",
  test:"პირველი სამი შეფასების შემდეგ ვკითხოთ, რა დაამახსოვრდათ. ახსენებენ თუ არა თავად არჩევანის სიმშვიდეს?",
  reconsiderIf:"თუ შეფასებას წინასწარ ვალდებულებად აღიქვამენ.",
}
const trial = {manner:"სასინჯი ტონი", sample:"სასინჯი ფრაზა", transfer:"სხვა სიტუაცია"}
const opinion = {decision:"private opinion", basis:"context", tradeoff:"cost", reversibleTest:"test"}
const adviceSteps = ["independent_strategist", "growth_strategist", "independent_spend_review"]

function fixture(goal = weeklyGoal, revised = false, ownerStatements: readonly string[] = [],
  suggested: BrandMemory | null = null, selected: BrandMemory | null = null) {
  const council: StrategyCouncil = revised ? {clarification:{parentRevision:1, notes:[
    {source:"owner", receivedAt:"2026-09-07T09:00:00Z", statement},
  ]}} : {}
  const plan = strategyProposal()
  plan.channels.forEach(row => { row.action = "continue" })
  const calls: Parameters<typeof provider>[0] = []
  const runs: BrandModelRun[] = []
  const reason = createBrandReasoner(async run => { runs.push(run) }, {
    singleAttempt:true, apiKey:"offline", fetch:provider(calls,{
      brand_strategist:() => ({...opinion,brandMemory:suggested}),
      independent_strategist:() => ({...opinion,decision:"alternate opinion"}),
      growth_strategist:() => ({audience,byChannel,pathway:"path",milestones:"time",trialSpend:"private trial",
        goalSpend:"private full",measurement:"private metric"}),
      independent_spend_review:() => ({weakPoint:"risk",lowerCost:"alternative"}),
      social_strategy:() => ({...plan,brandMemory:selected,weeklyGoal:goal,spend,reviewWhen,...(revised ? {revisionSummary:"შეიცვალა ვადა."} : {})}),
    }),
  })
  let saves = 0
  const run = () => proposeDirectorRecommendation(reason, {context:{active,brand:{proposedVoice:trial},motion:{brief:"private production instructions"}}, active, council, sources:[], week,
    ownerStatements, checkpoint:async () => { saves++ }, ...(revised ? {previousProposal:plan, founderComment:statement} : {})})
  return {run, council, calls, runs, saves:() => saves}
}

test("one director decision preserves the growth audience and exposes only the weekly handoff", async () => {
  const f = fixture()
  const proposal = await f.run()
  assert.equal(f.saves(),3)
  assert.equal(f.calls.length,4)
  assert.deepEqual(f.runs.map(run => run.step),[...adviceSteps,"social_strategy"])
  assert.equal(f.runs.at(-1)?.promptVersion,"strategic-director-v7")
  assert.equal(f.council.brand,undefined)
  assert.equal(proposal.brandMemory,null)
  for (const call of f.calls) assert.doesNotMatch(call.input,/private production instructions/)
  assert.doesNotMatch(f.calls[0]!.input,/private opinion/)
  assert.match(f.calls[1]!.instructions,/own the choice of the social audience/)
  const director = f.calls.at(-1)!
  assert.equal(JSON.parse(director.input).week,week)
  assert.equal(JSON.parse(director.input).council.brand,undefined)
  assert.ok(director.instructions.includes(WEEKLY_GOAL_RULES))
  assert.match(director.instructions,/Why might someone choose/)
  assert.match(director.instructions,/Treat colleagues as peers/)
  assert.doesNotMatch(director.instructions,/consider where video|Prefer a relevant partner/)
  assert.deepEqual(f.council.decision,{spend,reviewWhen})
  assert.deepEqual(proposal.weeklyBrief,{week,goal:weeklyGoal,audience,byChannel})
  assert.doesNotMatch(JSON.stringify(proposal),/private|weeklyGoal|reviewWhen/)
  f.council.growth!.byChannel[0]!.audience = "changed after recommendation"
  assert.deepEqual(proposal.weeklyBrief!.byChannel,byChannel)
})

test("the regular feed separates voluntary readership from the owner's commercial pathway", async () => {
  const f = fixture()
  const proposal = await f.run()
  const [independent, growth, , director] = f.calls
  assert.equal(independent!.instructions.includes(regularFeedQuestion), regularFeedPilot)
  assert.equal(director!.instructions.includes(regularFeedQuestion), regularFeedPilot)
  assert.equal(growth!.instructions.includes("people around prospective buyers"), regularFeedPilot)
  assert.equal(WEEKLY_GOAL_RULES.includes("does not require a buying step"), regularFeedPilot)
  assert.match(director!.instructions, /Why might someone choose/)
  assert.deepEqual(proposal.weeklyBrief, {week,goal:weeklyGoal,audience,byChannel})
  assert.equal(f.calls.length, 4)
})

test("revision reassesses the outcome and retains the private synthesis separately", async () => {
  const f = fixture(weeklyGoal,true)
  const proposal = await f.run()
  assert.deepEqual(f.runs.map(run => run.step),[...adviceSteps,"social_strategy"])
  assert.equal(f.runs.at(-1)?.promptVersion,"strategic-director-revision-v7")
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
  assert.equal(f.runs.at(-1)?.promptVersion,"strategic-director-v7")
  for (const call of f.calls) assert.ok(!call.input.includes(statement))
  assert.equal(f.council.decision,undefined)
})

test("a fresh assessment preserves dated owner facts without suggesting a previous solution",async()=>{
  const f=fixture()
  f.council.clarification={parentRevision:1,freshAssessment:true,brandConsultation:"rebrand",notes:[
    {source:"owner",receivedAt:"2026-09-07T09:00:00Z",statement:"15 იანვარს ვიხსნებით."}
  ]}
  await f.run()
  assert.equal(f.runs.at(-1)?.promptVersion,"strategic-director-fresh-v6")
  assert.deepEqual(f.runs.map(run => run.step),[...adviceSteps,"social_strategy"])
  for (const call of f.calls) assert.doesNotMatch(call.input,/brandConsultation|rebrand|private opinion/)
  assert.match(f.calls[0]!.input,/15 იანვარს/)
  assert.match(f.calls.at(-1)!.input,/15 იანვარს/)
  assert.doesNotMatch(f.calls.at(-1)!.instructions,/Review the previous proposal/)
  assert.equal(f.council.decision?.revisionSummary,undefined)
  const mixed=fixture(weeklyGoal,true)
  mixed.council.clarification!.freshAssessment=true
  await assert.rejects(mixed.run,/Mixed strategy inputs/)
  assert.equal(mixed.calls.length,0)
})

test("the director can originate an association without a consultant", async () => {
  const f = fixture(weeklyGoal,false,[],null,memory)
  const proposal = await f.run()
  assert.deepEqual(f.runs.map(run => run.step),[...adviceSteps,"social_strategy"])
  assert.equal(f.council.brand,undefined)
  assert.deepEqual(proposal.brandMemory,memory)
  assert.deepEqual(JSON.parse(f.calls.at(-1)!.input).brand.proposedVoice,trial)
  assert.doesNotMatch(JSON.stringify(proposal.weeklyBrief),/brandMemory|desiredFeeling/)
  assert.deepEqual(independentFacts({basis:{brandMemory:memory,proposedVoice:trial}}),{basis:{}})
})

test("only an explicit revision consults a specialist after audience and spend review", async () => {
  const refined = {...memory, voice:"ჯერ ავხსნათ, რას ვხედავთ, შემდეგ დავაზუსტოთ, რა რჩება გასარკვევი."}
  for (const [reason,choice] of [["rebrand",refined],["repositioning",null]] as const) {
    const f = fixture(weeklyGoal, true, [], memory, choice)
    f.council.clarification!.brandConsultation = reason
    const proposal = await f.run()
    assert.deepEqual(f.runs.map(run => run.step),[...adviceSteps,"brand_strategist","social_strategy"])
    assert.equal(f.saves(),4)
    assert.equal(f.runs[3]?.promptVersion,"brand-consultation-v1")
    for (const call of f.calls.slice(0,3)) {
      assert.doesNotMatch(call.input,/proposedVoice|brandMemory|სასინჯი ფრაზა|private opinion/)
    }
    const consultation = f.calls[3]!
    assert.deepEqual(JSON.parse(consultation.input).brand.proposedVoice,trial)
    assert.match(consultation.instructions,/proposedVoice is a trial/)
    assert.match(consultation.instructions,/Likes and reach do not establish emotion/)
    assert.doesNotMatch(consultation.input,/alternate opinion|private trial|private full|private metric/)
    assert.deepEqual(JSON.parse(f.calls.at(-1)!.input).council.brand.brandMemory,memory)
    assert.deepEqual(f.council.brand?.brandMemory,memory)
    assert.deepEqual(proposal.brandMemory,choice)
    assert.deepEqual(proposal.weeklyBrief,{week,goal:weeklyGoal,audience,byChannel})
    assert.equal(f.calls.length,5)
  }
})

test("retry reuses the consultation checkpoint after a rejected director response", async () => {
  const failed = fixture(statement,true,[],memory)
  failed.council.clarification!.brandConsultation = "rebrand"
  await assert.rejects(failed.run,/MODEL_CONTRACT/)
  assert.equal(failed.saves(),4)
  assert.equal(failed.council.decision,undefined)
  const retry = fixture(weeklyGoal,true,[],null,memory)
  Object.assign(retry.council,structuredClone(failed.council))
  const proposal = await retry.run()
  assert.deepEqual(retry.runs.map(run => run.step),["social_strategy"])
  assert.equal(retry.saves(),0)
  assert.deepEqual(JSON.parse(retry.calls[0]!.input).council.brand.brandMemory,memory)
  assert.deepEqual(proposal.brandMemory,memory)
})

test("private notes and duplicate counter-signals are rejected even without a consultant", async () => {
  const leaked = {...memory,voice:statement}
  for (const selected of [leaked,{...memory,reconsiderIf:memory.test}]) {
    const f = fixture(weeklyGoal, false, ["სხვა შენიშვნა. " + statement], null, selected)
    await assert.rejects(f.run,/MODEL_CONTRACT/)
    assert.equal(f.council.decision,undefined)
    assert.ok(!JSON.stringify(f.runs).includes(statement))
  }
  for (const [suggested,selected] of [[leaked,null],[memory,leaked]] as const) {
    const f = fixture(weeklyGoal,true,[],suggested,selected)
    f.council.clarification!.brandConsultation = "repositioning"
    await assert.rejects(f.run,/MODEL_CONTRACT/)
    assert.equal(f.council.decision,undefined)
    assert.ok(!JSON.stringify(f.runs).includes(statement))
    if (suggested === leaked) {
      assert.equal(f.saves(),3)
      assert.equal(f.council.brand,undefined)
    }
  }
})

test("professional guidance reaches both strategists as scoped reasoning, independently of the trial voice", () => {
  const guide = {use:"decision_support_only", category:"შეკეთება", decision:"რა ჩანს ფოტოზე?",
    criteria:"გარეგნული დაზიანება და შიდა ცვეთა სხვადასხვა შემოწმებას საჭიროებს.",
    verify:"რომელი ნაწილი უნდა ნახოს ხელოსანმა ადგილზე?", limits:"ფოტოთი სამუშაოს ვადა არ დგინდება.",
    sourceOrdinal:1, observedOn:"2026-09-07"}
  const knowledge = {decisionGuides:[guide]}
  const input = {brandKnowledge:knowledge,brand:{proposedVoice:trial}}
  const call = brandStrategistCall(input)
  assert.deepEqual(call.input,input)
  assert.deepEqual(independentFacts(input),{brandKnowledge:knowledge,brand:{}})
  assert.match(call.prompt,/decisionGuides/)
  assert.match(call.prompt,/condition could change the answer/)
  assert.match(call.prompt,/reason for a price difference/)
  assert.deepEqual(call.schema,brandStrategistCall({}).schema)
})

test("new choices are explicit, bounded and cannot grant approval", () => {
  const quote = 'ფასს "მხოლოდ ჩვენ" დავაზუსტებთ.'
  const {schema,validate,input} = brandStrategistCall({brandMemory:memory,proposedVoice:trial},[quote])
  assert.deepEqual(input,{proposedVoice:trial})
  for (const value of [null,memory]) assert.deepEqual(validateSchema({...opinion,brandMemory:value},schema),[])
  for (const value of [opinion,{...opinion,brandMemory:{...memory,approved:true}},
    {...opinion,brandMemory:{...memory,desiredFeeling:"ა".repeat(161)}},{...opinion,brandMemory:{...memory,voice:" "}}])
    assert.ok(validateSchema(value,schema).length)
  for (const reason of [quote,"სარეკლამო ბიუჯეტი 450 ლარია.","599 33 22 11","@client","https://test.example"])
    assert.ok(validate?.({...opinion,brandMemory:{...memory,reason}}).length)
})

test("retry accepts a legacy brand checkpoint without inventing consent or a new association", async () => {
  const f = fixture()
  f.council.brand = opinion
  const proposal = await f.run()
  assert.equal(f.calls.length,4)
  for (const call of f.calls.slice(0,3)) assert.doesNotMatch(call.input,/private opinion/)
  assert.equal(proposal.brandMemory,null)
  assert.deepEqual(f.council.brand,opinion)
})

test("a paid single call handles experience while old dossiers and the short study keep their contracts", () => {
  const payload = emptyDiscovery({website:"",language:"ka",notes:statement})
  payload.understanding = {...understanding}
  delete payload.understanding.experience
  const old = strategyCall({},[],undefined,false,payload,"")
  payload.understanding.experience = [{person:audience,situation:memory.moment,before:null,during:null,after:null,
    alternative:null,sourceKey:"s",exactExcerpt:"შეფასება ფოტოს მიხედვით."}]
  const study = strategyCall({},[],undefined,true,payload,"")
  const paid = strategyCall({},[],undefined,false,payload,"")
  assert.match(paid.prompt,/strategic director/)
  assert.match(paid.prompt,/Why might someone choose/)
  assert.doesNotMatch(paid.prompt,/council\.brand|Prefer a relevant partner/)
  assert.match(paid.prompt,/decisionGuides/)
  assert.match(paid.prompt,/missing checks in proofNeeds/)
  assert.deepEqual([old.version,study.version,paid.version],["social-strategy-v6","study-strategy-v3","social-strategy-v8"])
  const proposal = strategyProposal()
  for (const call of [old,study]) {
    assert.deepEqual(validateSchema(proposal,call.schema),[])
    assert.ok(validateSchema({...proposal,brandMemory:null},call.schema).length)
  }
  assert.ok(validateSchema(proposal,paid.schema).length)
  assert.deepEqual(validateSchema({...proposal,brandMemory:memory},paid.schema),[])
  assert.deepEqual(paid.validate?.({...proposal,brandMemory:null}),[])
  assert.ok(paid.validate?.({...proposal,brandMemory:{...memory,voice:statement}}).length)
})
