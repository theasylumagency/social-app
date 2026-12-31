import { test } from "node:test"
import assert from "node:assert/strict"
import { creativeSituations, type CreativeInput, type SituationWork } from "../src/blueprints/social/creative/model"
import { completeSituations, exploreSituation, nextSituations } from "../src/application/weekly-planning/creative"
import { createBrandReasoner, type BrandModelRun } from "../src/infrastructure/models/brand-reasoning"
import { audienceResearchFixture, creativeFixture } from "./creative-fixture"
import { culturalContext } from "../src/blueprints/social/calendar"

const input: CreativeInput = {
  ...creativeFixture().input,
  calendar: culturalContext("2027-01-04"),
  offers: [{ name: "წიგნი", description: "გამოცემა" }],
  assortment: { scope: "observed", categories: ["წიგნები"], observedItems: 1, omittedNames: 0, omittedCategories: 0,
    groups: [{ category: "წიგნები", names: ["პირველი წიგნი"] }] },
  audienceHypotheses: audienceResearchFixture().situations,
}

function transport(model: string, answers: string[][]) {
  const calls: string[] = [], audits: BrandModelRun[] = []
  const reason = createBrandReasoner(async r => { audits.push(r) }, {
    model, apiKey: "unused", reasoningEffort: "low",
    fetch: async (_, init) => {
      calls.push(String(init?.body))
      const ideas = answers.shift()
      assert.ok(ideas)
      return Response.json({ status: "completed", usage: { input_tokens_details: { cached_tokens: 2048 } },
        output: [{ content: [{ type: "output_text", text: JSON.stringify({ ideas }) }] }] })
    },
  })
  return { reason, calls, audits }
}

test("each distinct research and discovery situation has its own call with byte-identical shared prefix", async () => {
  const a = input.audiences[0]!
  const extended = { ...input, audiences: [a, { ...a, name: " " + a.name + " " }, { ...a, situation: "კიდევ ერთი მომენტი" }] }
  const situations = creativeSituations(extended)
  assert.equal(situations.length, 4)
  const { calls, audits, reason } = transport("gpt-6.3-astra", situations.map((_,i) => ["a" + i, "b" + i]))
  for (const i of situations.keys()) await exploreSituation(extended, i, reason)
  const bodies = calls.map(c => JSON.parse(c))
  for (const [i, body] of bodies.entries()) {
    assert.deepEqual(body.prompt_cache_options, {mode: "explicit"})
    assert.equal(body.store, false)
    assert.equal(body.instructions, undefined)
    assert.equal(body.max_output_tokens, 900)
    assert.deepEqual(body.input.map((m: {role:string}) => m.role), ["developer", "user", "user"])
    const shared = body.input[1].content[0]
    assert.equal(shared.prompt_cache_breakpoint.mode, "explicit")
    assert.equal(Object.keys(JSON.parse(shared.text)).at(-1), "assortment")
    assert.ok(shared.text.includes("წიგნები"))
    assert.doesNotMatch(shared.text,/პირველი წიგნი/)
    assert.doesNotMatch(shared.text, /audienceHypotheses|audiences|platforms|remembranceScope|commercialFit/)
    assert.equal(JSON.stringify(body.input.slice(0, 2)), JSON.stringify(bodies[0].input.slice(0, 2)))
    assert.deepEqual(JSON.parse(body.input[2].content), { situation: situations[i] })
    assert.doesNotMatch(body.input[2].content, /basis|priority|platforms/)
    assert.equal(body.prompt_cache_key, bodies[0].prompt_cache_key)
  }
  assert.equal(new Set(audits.map(r => r.inputHash)).size, situations.length)
  assert.deepEqual(audits[1]!.usage, { input_tokens_details: { cached_tokens: 2048 } })
  await assert.rejects(() => exploreSituation(extended, 9, reason), /Unknown/)
  assert.equal(calls.length, 4)
})

test("unsupported legacy models keep JSON order and bounded repairs without cache parameters", async () => {
  const { calls, reason } = transport("gpt-5.5", [["one"], ["one","two","three"]])
  assert.deepEqual(await exploreSituation(input, 0, reason), ["one","two","three"])
  const body = JSON.parse(calls[0]!)
  assert.ok(!body.prompt_cache_options)
  assert.deepEqual(Object.keys(JSON.parse(body.input)).slice(-2), ["assortment","situation"])
  assert.ok(JSON.parse(JSON.parse(calls[1]!).input).validationFailures.length)
  const wrong = transport("gpt-6.3-astra", [["one"," one "], ["a","b","c","d"]])
  await assert.rejects(() => exploreSituation(input, 0, wrong.reason), /MODEL_CONTRACT/)
  assert.equal(wrong.calls.length, 2)
})

test("one cold call then waves of three, recovering missing slots without changing order", () => {
  const cases = Array.from({ length: 38 }, (_, i) => ({ name: "A", situation: "moment " + i }))
  const work: SituationWork = { input: { business: "B", audiences: cases, platforms:["facebook"] }, results: {} }
  assert.deepEqual(nextSituations(work), [0])
  work.results[0] = ["first","second"]
  assert.deepEqual(nextSituations(work), [1,2,3])
  work.results[3] = ["k","l"]
  work.results[1] = ["c","d","e"]
  assert.deepEqual(nextSituations(work), [2,4,5])
  assert.throws(() => completeSituations(work), /Incomplete/)
  while (nextSituations(work).length) {
    for (const i of nextSituations(work).reverse()) work.results[i] = ["a"+i,"b"+i]
  }
  const all = completeSituations(work)
  assert.equal(all.directions.length, 77)
  assert.equal(all.directions.at(-1)?.key, "c77")
  assert.equal(all.directions.at(-1)?.situationIndex, 37)
  assert.equal(all.directions[5]?.coreThought,"a2")
  assert.deepEqual(all.directions.map(d => d.situationIndex), completeSituations(JSON.parse(JSON.stringify(work))).directions.map(d => d.situationIndex))
})

test("only a truncated slot can share the single transport retry, with usage for both attempts", async () => {
  const audits: BrandModelRun[] = [], sent: string[] = []
  const reason = createBrandReasoner(async r => { audits.push(r) }, {
    apiKey: "unused", model: "gpt-6.3-astra", sleep: async () => {},
    fetch: async (_, init) => {
      sent.push(String(init?.body))
      if (sent.length === 2) return Response.json({ status: "completed", usage: { output_tokens: 210 },
        output: [{ content: [{ type: "output_text", text: JSON.stringify({ ideas: ["a", "b"] }) }] }] })
      return Response.json({status:"incomplete",usage:{output_tokens:900},
        incomplete_details:{reason: sent.length === 1 ? "max_output_tokens" : "content_filter"}})
    },
  })
  assert.deepEqual(await exploreSituation(input, 1, reason), ["a","b"])
  assert.equal(sent[0], sent[1])
  assert.deepEqual(audits.map(r => r.usage), [{output_tokens:900},{output_tokens:210}])
  await assert.rejects(() => exploreSituation(input, 2, reason), /MODEL_INCOMPLETE/)
  assert.equal(sent.length, 3)
})
