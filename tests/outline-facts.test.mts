import assert from "node:assert/strict"
import test from "node:test"
import type { Pool } from "pg"
import { planningFixture } from "./weekly-planning-fixture"
import { preparationFixture } from "./weekly-preparation-fixture"
import { currentWeek } from "../src/application/dashboard/model"
import { outlineSources,reviewOutlineFacts } from "../src/application/weekly-planning/outline-facts"
import { hydrateOutlineRun } from "../src/infrastructure/postgres/outline-sources"
import { planningDiscoveryPayload } from "../src/blueprints/social/brand-discovery/model"
import { preparationTasks } from "../src/blueprints/social/ideas/preparation"
import type { BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import type { Claim } from "../src/blueprints/social/ideas"

const sentence = "ჩვენი სახელოსნო მიღებულ ნივთს ფოტოთი აფასებს."
async function fixture() {
  const run = await planningFixture()
  run.week = currentWeek()
  const b = run.payload.basis
  b.confirmedAt = new Date(Date.now()-10000).toISOString()
  b.payload.input.website = "workshop.example"
  b.payload.sources = [{key:"shop",url:"https://workshop.example/",title:"Workshop",
    text:sentence+"\nInternal unrelated line.",capturedAt:b.confirmedAt}]
  b.payload.evidence = [{id:"s",key:"shop",sourceKey:"shop",exactExcerpt:sentence,statement:"Do not send interpretation"}]
  const payload=preparationFixture(run.brandId)
  payload.copies={}; payload.review=null
  const ref=outlineSources(run,payload,new Date().toISOString())[0]!.ref
  return {run,payload,ref}
}
function reply(fields:Record<string,unknown>):BrandReasoner {
  return async <T,>(call:Parameters<BrandReasoner>[0])=>{
    assert.equal(call.step,"outline_facts")
    assert.doesNotMatch(JSON.stringify(call.input),/Internal unrelated|Do not send interpretation/)
    return {decisions:[{id:"f1",disposition:"verified",ref:null,quote:sentence,question:null,why:null,...fields}]} as T
  }
}
test("scoped proof removes only the matched hold, never edits the posts and is idempotent",async()=>{
  const {run,payload,ref}=await fixture()
  const before=structuredClone(payload)
  const check={component:"frame" as const,reason:"production_check" as const,note:"ნებართვა",fix:null}
  payload.ideaBank![0]!.verdict.findings.push(check)
  await reviewOutlineFacts(run,payload,reply({ref}))
  assert.deepEqual(payload.outline,before.outline)
  assert.deepEqual(payload.ideaBank![0]!.verdict.findings,[check])
  assert.equal(payload.ideaBank![0]!.components.claims[0]!.evidence?.ref,ref)
  assert.equal(payload.outlineFacts?.decisions[0]?.disposition,"verified")
  const tasks=preparationTasks(payload,run.week,run.brandId,new Date().toISOString())
  assert.equal(tasks.some(x=>x.owner==="brand"||x.invalid),false)
  await reviewOutlineFacts(run,payload,async()=>{throw Error("duplicate call")})
})
test("forged, mismatched, sensitive or misclassified evidence cannot resolve a task",async()=>{
  for(const type of ["technical","safety","legal","delivery","price","warranty","stock","other"] as Claim["type"][]) {
    const {run,payload,ref}=await fixture()
    const claim=payload.ideaBank![0]!.components.claims[0]!
    claim.type=type
    if(type==="other") claim.text="შეკვეთა 25 ლარი ღირს."
    await reviewOutlineFacts(run,payload,reply({ref}))
    assert.equal(claim.verification,"unverified")
    assert.equal(payload.outlineFacts?.decisions[0]?.disposition,"internal")
  }
  for(const overrides of [{ref:"unknown"},{quote:"სრულიად სხვა მტკიცება"}]){
    const {run,payload,ref}=await fixture()
    await reviewOutlineFacts(run,payload,reply({ref,...overrides}))
    assert.equal(payload.ideaBank![0]!.verdict.state,"conditional")
    assert.equal(payload.outlineFacts?.decisions[0]?.disposition,"internal")
  }
})
test("owner questions require a specific sentence and reason, no credentials or links",async()=>{
  const question="რომელ დღეს დაიწყებთ შეკვეთების მიღებას?"
  const why="პასუხის მიხედვით შევარჩევთ გამოქვეყნების თარიღს."
  for (const [q,w,expected] of [[question,why,"ask"],[question,null,"internal"],["შეგიძლიათ მოგვაწოდოთ პაროლი?",why,"internal"],
    [question,"იხილეთ https://example.org აქ.","internal"]] as const){
    const {run,payload}=await fixture()
    await reviewOutlineFacts(run,payload,reply({disposition:"ask",quote:null,question:q,why:w}))
    assert.equal(payload.outlineFacts?.decisions[0]?.disposition,expected)
    assert.equal(payload.outlineFacts?.decisions[0]?.question,expected==="ask"?question+" "+why:undefined)
  }
})
test("omission is never evidence and a malformed review cannot change the bank",async()=>{
  const {run,payload}=await fixture()
  const before=structuredClone(payload)
  await assert.rejects(reviewOutlineFacts(run,payload,reply({id:"unrelated"})),/MODEL_CONTRACT/)
  assert.deepEqual(payload,before)
  await reviewOutlineFacts(run,payload,reply({disposition:"omit",quote:null}))
  assert.equal(payload.outlineFacts?.decisions[0]?.disposition,"omit")
  assert.deepEqual(payload.ideaBank,before.ideaBank)
  delete payload.outlineFacts
  payload.outline!.posts=[]
  await reviewOutlineFacts(run,payload,async()=>{throw Error("off-schedule")})
  assert.equal(payload.outlineFacts,undefined)
})
test("server hydration rejects new revisions, honors ownership, keeps raw sources off original run",async()=>{
  const {run}=await fixture()
  const b=run.payload.basis
  const row={session_id:b.sessionId,revision:b.revision,confirmed_at:new Date(b.confirmedAt),payload:b.payload}
  b.payload=planningDiscoveryPayload(b.payload)
  const db={query:async(_sql:string,args:string[])=>{
    assert.deepEqual(args,[run.ownerId,run.brandId]);return {rows:[row]}
  }} as unknown as Pool
  const hydrated=await hydrateOutlineRun(db,run)
  assert.equal(b.payload.sources[0]!.text,"")
  assert.ok(hydrated.payload.basis.payload.sources[0]!.text.includes(sentence))
  row.revision++
  await assert.rejects(hydrateOutlineRun(db,run),/changed/)
})

test("an unusual official product description with its exact model can count as knowledge, never extra promises", async()=>{
  for(const [text,expected] of [
    ["ვქმნით პორტატიულ დროის მანქანას T-700.","verified"],
    ["ვქმნით პორტატიულ დროის მანქანას T-701.","internal"],
    ["დროის მანქანა T-700 25 ლარი ღირს.","internal"],
    ["დროის მანქანა T-700 უსაფრთხოა.","internal"],
  ] as const){
    const {run,payload}=await fixture()
    const quote="ვქმნით პორტატიულ დროის მანქანას T-700."
    const dossier=run.payload.basis.payload
    dossier.sources[0]!.text=dossier.evidence[0]!.exactExcerpt=quote
    payload.ideaBank![0]!.components.claims[0]!.text=text
    const ref=outlineSources(run,payload,new Date().toISOString())[0]!.ref
    await reviewOutlineFacts(run,payload,reply({ref,quote}))
    assert.equal(payload.outlineFacts!.decisions[0]!.disposition,expected)
    assert.equal(payload.ideaBank![0]!.components.claims[0]!.verification,expected==="verified"?"verified":"unverified")
  }
})

test("editorial advice stays scoped, does not suppress the idea, and never exposes model prose",async()=>{
  for(const why of ["fictional","incidental","PRIVATE bearer token abcde",null]){
    const {run,payload}=await fixture()
    await reviewOutlineFacts(run,payload,reply({disposition:"omit",quote:null,why}))
    const tasks=preparationTasks(payload,run.week,run.brandId,new Date().toISOString())
    assert.equal(payload.outlineFacts!.decisions[0]!.advice,why==="fictional"||why==="incidental"?why:"source")
    assert.doesNotMatch(JSON.stringify([tasks,payload.outlineFacts]),/PRIVATE|bearer|ამოიღეთ/)
    assert.match(tasks[0]!.action,/ავტორი წყვეტს/)
  }
})

test("short concrete questions survive punctuation differences and invalid ones get a chance for repair",async()=>{
  const {run,payload}=await fixture()
  const ask={disposition:"ask",question:"როდის ვხსნით",why:"თარიღს გახსნის აფიშაზე დავწერთ",quote:null}
  await reviewOutlineFacts(run,payload,async <T,>(call:Parameters<BrandReasoner>[0])=>{
    const invalid=await reply({...ask,question:"პაროლი?"})(call)
    assert.equal(call.advise?.(invalid).length,1)
    return reply(ask)<T>(call)
  })
  assert.equal(payload.outlineFacts!.decisions[0]?.question,"როდის ვხსნით? თარიღს გახსნის აფიშაზე დავწერთ.")
})
