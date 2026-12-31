import test from "node:test"
import assert from "node:assert/strict"
import { reviewFinalQuestions } from "../src/application/weekly-planning/final-questions"
import { preparationView, recordPreparation, requirePostPreparation } from "../src/application/weekly-planning/preparation"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import type { PostsBatch } from "../src/blueprints/social/weekly-planning/posts"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { editorPreparation } from "../src/lib/brand/editor-preparation"
import { completePlanningFixture, planningFixture } from "./weekly-planning-fixture"
import { preparationFixture } from "./weekly-preparation-fixture"

const question = "რომელი ნივთების შეფასება შეგიძლიათ ფოტოთი? მკითხველს უნდა ავუხსნათ, როდის სჭირდება ნივთის ადგილზე მოტანა."
const invitation = "როგორ აღწერდი შენს ჩანთას? მოგვწერე, რისი შენარჩუნება გინდა."
const promise = "გამოგვიგზავნე ფოტო და გეტყვით, რა მდგომარეობაშია ჩანთა."
async function fixture() {
  const run = await completePlanningFixture(await planningFixture())
  const payload = preparationFixture(run.brandId)
  payload.studioReview = payload.studioReviewed = true
  const row = payload.ideaBank![0]!
  const claim = row.components.claims[0]!
  const finding = row.verdict.findings[0]!
  finding.note = "PRIVATE EDITOR NOTE"
  const decision = {key:row.key,ideaId:row.id,claimId:claim.id,text:claim.text,disposition:"ask" as const,question}
  payload.outlineFacts = {version:1,reviewedAt:run.createdAt,decisions:[decision]}
  for (const [key,copy] of Object.entries(payload.copies)) {
    for (const v of copy.variants) v.caption = key==="p3" ? "UNRELATED CAPTION" : invitation
  }
  const batch:PostsBatch = {payload,runId:run.id,status:"ready",step:"ready",error:null,approvedAt:null,
    leaseUntil:null,updatedAt:run.createdAt}
  const read = () => {
    const tasks = preparationView(run,payload,[])
    return {tasks,...editorPreparation(tasks,batch,run)}
  }
  const calls:BrandModelCall[] = []
  function model(disposition:"retain"|"not_used"):BrandReasoner {
    return async <T,>(call:BrandModelCall) => {
      calls.push(call)
      const response = {decisions:[{id:"f1",disposition}]}
      assert.deepEqual(validateSchema(response,call.schema),[])
      assert.deepEqual(call.validate?.(response) ?? [],[])
      return response as T
    }
  }
  return {run,payload,claim,decision,read,calls,model}
}

test("an invitation can return an unused question to the editor without certifying the claim or losing its history",async()=>{
  const {run,payload,claim,read,calls,model} = await fixture()
  const before = structuredClone(payload)
  const first = read()
  assert.deepEqual(first.requests.map(r=>r.postKeys),[["p1","p2"]])
  await reviewFinalQuestions(run,payload,model("not_used"))
  assert.equal(calls.length,1)
  const {items} = calls[0]!.input as {items:{statement:string;question:string;placements:unknown[]}[]}
  assert.equal(items.length,1)
  assert.equal(items[0]!.statement,claim.text)
  assert.equal(items[0]!.question,question)
  assert.equal(items[0]!.placements.length,2)
  assert.ok(JSON.stringify(items).includes(invitation))
  assert.doesNotMatch(JSON.stringify(items),/UNRELATED CAPTION|PRIVATE EDITOR NOTE/)
  const after = read()
  assert.equal(after.tasks.length,1)
  assert.equal(after.tasks[0]!.owner,"editor")
  assert.equal(after.tasks[0]!.revision,first.tasks[0]!.revision)
  assert.equal(after.tasks[0]!.answer,null)
  assert.equal(after.internalCount,1)
  assert.deepEqual(after.requests,[])
  assert.equal(claim.verification,"unverified")
  assert.deepEqual(payload.outlineFacts,before.outlineFacts)
  assert.deepEqual(payload.ideaBank,before.ideaBank)
  assert.deepEqual(payload.copies,before.copies)
  assert.deepEqual(payload.preparationEvidence,before.preparationEvidence)
  for (const key of ["p1","p2"]) assert.throws(()=>requirePostPreparation(run,payload,[],key))
})

test("an assertion in just one channel variant retains the question for the shared task",async()=>{
  const {run,payload,read,calls,model} = await fixture()
  payload.copies.p2!.variants[1]!.caption = promise
  await reviewFinalQuestions(run,payload,model("retain"))
  assert.equal(calls.length,1)
  assert.ok(JSON.stringify(calls[0]!.input).includes(promise))
  const after = read()
  assert.equal(after.tasks[0]!.owner,"brand")
  assert.equal(after.tasks[0]!.answer,null)
  assert.deepEqual(after.requests.map(r=>r.postKeys),[["p1","p2"]])
  assert.ok(after.requests[0]!.text.endsWith(question))
})

test("a decision applies only to the reviewed run, content, media and version",async()=>{
  const {run,payload,read,model} = await fixture()
  await reviewFinalQuestions(run,payload,model("not_used"))
  assert.equal(read().tasks[0]!.owner,"editor")
  for (const changed of [{...run,id:"another"},{...run,ownerId:"other"},{...run,version:run.version+1}]) {
    assert.equal(preparationView(changed,payload,[])[0]!.owner,"brand")
  }
  const asset = {id:"new",postKey:"p2",slot:0,name:"new.jpg",width:100,height:125}
  assert.equal(preparationView(run,payload,[asset])[0]!.owner,"brand")
  payload.copies.p3!.variants[0]!.caption = "An edit outside the shared task"
  assert.equal(read().tasks[0]!.owner,"editor")
  payload.copies.p2!.variants[0]!.caption = promise
  assert.equal(read().tasks[0]!.owner,"brand")
  payload.copies.p2!.variants[0]!.caption = invitation
  payload.outline!.posts[0]!.visual.description = "The workshop evaluates photographs"
  assert.equal(read().tasks[0]!.owner,"brand")
})

test("model failures and incomplete or ambiguous answers leave the actual owner question open",async()=>{
  for (const reply of [null,[],[{id:"f9",disposition:"not_used"}],
      [{id:"f1",disposition:"not_used"},{id:"f1",disposition:"retain"}]]) {
    const {run,payload,read} = await fixture()
    const before = read()
    let attempts = 0
    await reviewFinalQuestions(run,payload,async<T,>()=>{
      attempts++
      if (!reply) throw Error("model unavailable")
      return {decisions:reply} as T
    })
    assert.equal(attempts,1)
    assert.deepEqual(read(),before)
    assert.equal(read().tasks[0]!.owner,"brand")
  }
})

test("a final wording check cannot grant permission, replace specialist checks or supersede owner evidence",async()=>{
  for(const kind of ["technical","legal","safety","price","permission","receipt","paused","incomplete","legacy"] as const) {
    const {run,payload,claim,decision,read,calls,model} = await fixture()
    if (kind==="permission") {
      decision.question = "გვაქვს ამ ფოტოს გამოქვეყნების უფლება? სურათის გამოსაყენებლად ავტორის თანხმობა გვჭირდება."
      payload.outline!.posts[0]!.visual.source = "client_original"
    } else if (kind==="receipt") {
      const evidence=recordPreparation(run,payload,[],read().tasks[0]!.revision,"დადასტურებულია მფლობელთან.")
      assert.ok(evidence)
      payload.preparationEvidence=evidence
    } else if (kind==="paused") payload.studioPause=true
    else if (kind==="incomplete") delete payload.copies.p2
    else if (kind==="legacy") delete payload.studioReview
    else claim.type=kind
    const before=read()
    if(kind==="permission") {
      assert.ok(before.tasks.some(t=>t.owner==="production"&&t.needsMedia))
      assert.ok(before.tasks.some(t=>t.owner==="brand"))
    }
    if(kind==="receipt") assert.ok(before.tasks[0]!.answer)
    await reviewFinalQuestions(run,payload,model("not_used"))
    assert.equal(calls.length,0,kind)
    assert.deepEqual(read(),before,kind)
  }
})

test("screenplay changes and conflicting stored decisions reopen the question, while retries reuse the original decision",async()=>{
  const {run,payload,read,calls,model} = await fixture()
  const cut = {script:"მოგვიყევი შენი ამბავი",onScreenText:["რას შეინახავდი?"],treatment:"ხედი სახელოსნოში"}
  payload.editorial={active:["facebook","instagram"],videoPaused:false,briefs:{creative:"",channels:{}},
    first:{},replies:{},scripts:{p1:cut}}
  payload.outline!.posts[0]!.format="reel"
  for (const variant of payload.copies.p1!.variants) {
    variant.script=cut.script
    variant.onScreenText=[...cut.onScreenText]
  }
  await reviewFinalQuestions(run,payload,model("not_used"))
  assert.equal(read().tasks[0]!.owner,"editor")
  assert.ok(JSON.stringify(calls[0]!.input).includes(cut.treatment))
  await reviewFinalQuestions(run,payload,model("retain"))
  assert.equal(calls.length,1)
  cut.treatment=promise
  assert.equal(read().tasks[0]!.owner,"brand")
  cut.treatment="ხედი სახელოსნოში"
  assert.equal(read().tasks[0]!.owner,"editor")
  const decisions=payload.finalQuestions!.decisions
  decisions.push({...decisions[0]!,disposition:"retain"})
  assert.equal(read().tasks[0]!.owner,"brand")
})
