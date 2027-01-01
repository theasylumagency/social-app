import assert from "node:assert/strict"
import test from "node:test"
import { emptyDiscovery } from "../src/blueprints/social/brand-discovery/model"
import { consultDirector, type DirectorTurn } from "../src/blueprints/social/strategy/director-dialogue"
import type { WeekEvidence } from "../src/blueprints/social/strategy/model"
import { createBrandReasoner, type BrandModelRun } from "../src/infrastructure/models/brand-reasoning"
import { approvedStrategy } from "./social-strategy-fixture"

const today = "2026-12-29"
const askedAt = today + "T16:34:00Z"
const answer = { decision: "answer", reply: "ჯერ შევამოწმოთ, რომელი კითხვები რჩება პასუხგაუცემელი.", reason: null, brief: "", brandConsultation: null }
const clarify = { ...answer, decision: "clarify", reply: "გახსნის თარიღი უკვე გადაწყვეტილია?" }
const revise = { decision: "revise", reply: "ვადა შეიცვალა. ახალ ვარიანტს შემოგთავაზებ.", reason: "businessPriority",
  brief: "მფლობელმა დაადასტურა იანვრის გახსნა. საჭიროა კვირის მიზნის გადახედვა.", brandConsultation: null }

function fixture() {
  const payload = emptyDiscovery({ website: "", notes: "private-intake", language: "ka" })
  payload.ownerResponses = [{question: "როდის?", answer: "იანვარში"}]
  const strategy = approvedStrategy({ sessionId: "private-session", revision: 1, confirmedAt: askedAt, payload })
  strategy.payload.channelStudy = { key: "private-account", status: "ready", active: ["facebook", "instagram"],
    reports: [{ channel: "facebook", connected: true, summary: "გვერდი ახალია", evidence: "ერთი პოსტი", advice: "მონაცემები შევაგროვოთ", unknown: "მოთხოვნა" }] }
  strategy.payload.council = {
    decision: { spend: "რეკლამა ჯერ არ გირჩიე.", reviewWhen: "მოთხოვნის შეფასების შემდეგ." },
    clarification: { parentRevision: 1, brandConsultation: "rebrand", notes: [{source:"owner", receivedAt: askedAt, statement: "ახალი სახელოსნო"}] },
    independent: {decision: "private-decision", basis: "", tradeoff: "", reversibleTest: ""},
  }
  strategy.payload.sources = [{ channel: "facebook", url: null, text: "private-source", availability: "accessible", capturedAt: askedAt }]
  return strategy
}

// Exercise the real structured-output adapter, substituting only its transport.
function model(result: unknown) {
  const requests: string[] = []
  const runs: BrandModelRun[] = []
  const reason = createBrandReasoner(async run => { runs.push(run) }, {
    apiKey: "offline", singleAttempt: true,
    fetch: async (_, init) => {
      requests.push(String(init?.body))
      return Response.json({output: [{content: [{type:"output_text", text: JSON.stringify(result)}]}]})
    },
  })
  return {reason, requests, runs}
}

test("dialogue uses the displayed strategy and completed exchanges, omitting raw sources, identifiers, failed messages and case records", async () => {
  const strategy = fixture()
  const before = structuredClone(strategy)
  const history: DirectorTurn[] = [
    { id: "private-turn", revision: 1, askedAt, status:"done", question:"სად ვიწყებთ?", reply:clarify.reply },
    { id: "2", revision: 1, askedAt, status:"failed", question:"private-failure" },
    { id: "3", revision: 1, askedAt, status:"pending", question:"private-pending" },
  ]
  const evidence: WeekEvidence[] = [{ week: "2026-12-28", reviewedAt:askedAt, availability:"available",
    observations: [{level:"public", source:"გვერდი", observation:"ერთი კითხვა"}], businessContext:"", execution:[], unknowns:[],
    inquiries: [{caseRef:"private-case", contactRef:"private-contact", channel:"facebook", product:"private-item",
      question:"price", privateSummary:"private-summary", source:"comment", followUp:"pending"}] }]
  const { reason, requests, runs } = model(revise)
  const question = "კი, 15 იანვარს."
  assert.deepEqual(await consultDirector(reason, strategy, history, question, evidence, today), revise)
  assert.deepEqual(strategy, before)
  assert.equal(requests.length, 1)
  assert.doesNotMatch(requests[0]!, /private-/)
  const body = JSON.parse(requests[0]!)
  assert.equal(body.store, false)
  assert.equal(body.tools, undefined)
  assert.doesNotMatch(body.instructions, /15 იანვარს/)
  const input = JSON.parse(body.input)
  assert.equal(input.today, today)
  assert.equal(input.status, "approved")
  assert.equal(input.strategy.objective, strategy.payload.proposal?.objective)
  assert.deepEqual(input.strategy.recommendation, strategy.payload.council?.decision)
  assert.deepEqual(input.priorClarifications, strategy.payload.council?.clarification?.notes)
  assert.doesNotMatch(body.input, /brandConsultation|rebrand/)
  assert.deepEqual(input.connected, ["facebook","instagram"])
  assert.equal(input.evidence[0].observations[0].observation, "ერთი კითხვა")
  assert.equal(input.conversation.length, 1)
  assert.equal(input.conversation[0].reply, clarify.reply)
  assert.equal(input.question, question)
  assert.deepEqual(runs.map(run => run.step), ["strategic_director_dialogue"])
  assert.equal(runs[0]!.promptVersion, "strategic-director-dialogue-v3")
  assert.doesNotMatch(JSON.stringify(runs), /15 იანვარს|private-/)
})

test("only a revision may request a scoped brand opinion in the private handoff", async () => {
  for (const [brandConsultation, question] of [
    ["rebrand", "კომპანიას სახელს ვუცვლით. როგორ შევინარჩუნოთ ცნობადობა?"],
    ["repositioning", "მასობრივი გაყიდვებიდან მხოლოდ ინდივიდუალურ შეკვეთებზე გადავდივართ. როგორ შევიცვალოთ?"],
  ] as const) {
    const response = { ...revise, brandConsultation, reason: "brandEvidence",
      reply: "ახალი მიმართულებისთვის სტრატეგიას გადავხედავ.",
      brief: "დამკვეთი ბრენდს ცვლის. შესაფასებელია, რა შეინარჩუნოს წინა შეთავაზებიდან." }
    const {reason} = model(response)
    assert.deepEqual(await consultDirector(reason, fixture(), [], question, [], today), response)
  }
})

test("a question can yield a direct answer or a follow-up with no revision authority", async () => {
  const strategy = fixture()
  strategy.status = "proposed"
  for (const reply of [answer, clarify]) {
    const {reason, requests} = model(reply)
    assert.deepEqual(await consultDirector(reason, strategy, [], "რატომ?", [], today), reply)
    assert.equal(requests.length, 1)
  }
})

test("contradictory replies, unsupported revisions and extra permissions fail the dialogue contract", async () => {
  for (const invalid of [
    {...answer, reason: "marketChange"}, {...clarify, brief: revise.brief}, {...revise, reason: null},
    {...revise, reason: "founderFeedback"}, {...revise, brief: "კი"}, {...revise, brief: "ა".repeat(2401)},
    {...answer, approved: true}, {...answer, reply: ""}, {...answer, decision:"publish"},
    {...answer, brandConsultation: "rebrand"}, {...clarify, brandConsultation: "repositioning"},
    {...revise, brandConsultation: "routine"}, {...revise, brandConsultation: undefined},
  ]) {
    const {reason} = model(invalid)
    await assert.rejects(consultDirector(reason, fixture(), [], "რატომ?", [], today), /MODEL_CONTRACT/)
  }
})

test("an unavailable strategy cannot start a paid call", async () => {
  const {reason, requests} = model(answer)
  const strategy = fixture()
  strategy.status = "superseded"
  await assert.rejects(consultDirector(reason, strategy, [], "რატომ?", [], today), /UNAVAILABLE/)
  strategy.status = "approved"
  strategy.payload.channelStudy!.active = []
  await assert.rejects(consultDirector(reason, strategy, [], "რატომ?", [], today), /UNAVAILABLE/)
  assert.equal(requests.length, 0)
})
