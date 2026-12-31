import { createHash } from "node:crypto"
import assert from "node:assert/strict"
import test from "node:test"
import { preparationView, requirePostPreparation } from "../src/application/weekly-planning/preparation"
import { validOwnerQuestion } from "../src/blueprints/social/ideas/preparation"
import type { PlanningRun } from "../src/blueprints/social/weekly-planning/model"
import type { PostsBatch, PostsPayload } from "../src/blueprints/social/weekly-planning/posts"
import { editorPreparation } from "../src/lib/brand/editor-preparation"
import { preparationFixture } from "./weekly-preparation-fixture"

const run = {id:"review",brandId:"brand",ownerId:"owner",version:1,week:"2027-04-05"} as PlanningRun
const at = "2027-04-05T09:00:00Z"
const question = "რომელი ნივთების შეფასება შეგიძლიათ ფოტოთი? მკითხველს უნდა ავუხსნათ, როდის სჭირდება ნივთის ადგილზე მოტანა."
type Decision = NonNullable<PostsPayload["outlineFacts"]>["decisions"][number]

function fixture(disposition: Decision["disposition"] = "ask") {
  const payload = preparationFixture(run.brandId)
  payload.studioReview = true
  const row = payload.ideaBank![0]!
  const claim = row.components.claims[0]!
  const decision:Decision = {key:row.key,ideaId:row.id,claimId:claim.id,text:claim.text,disposition,question}
  payload.outlineFacts = {version:1,reviewedAt:at,decisions:[decision]}
  const batch:PostsBatch = {runId:run.id,status:"ready",step:"ready",error:null,approvedAt:null,leaseUntil:null,updatedAt:at,payload}
  function read() {
    const tasks = preparationView(run,payload,[],at)
    return {tasks,...editorPreparation(tasks,batch,run)}
  }
  return {batch,payload,row,claim,decision,read}
}

test("A reviewed question reaches the right posts once, with its reason and without private evidence",()=>{
  const {batch,payload,row,claim,read} = fixture()
  row.verdict.findings[0]!.note = "PRIVATE PRODUCTION NOTE"
  const {tasks,requests,internalCount} = read()
  assert.equal(internalCount,0)
  assert.equal(tasks.length,1)
  assert.equal(tasks[0]!.owner,"brand")
  assert.equal(requests.length,1)
  assert.deepEqual(requests[0]!.postKeys,["p1","p2"])
  assert.ok(requests[0]!.text.endsWith("\n"+question))
  assert.ok(!requests[0]!.text.includes(claim.text))
  assert.doesNotMatch(JSON.stringify(requests),/PRIVATE|claim-1/)
  assert.throws(()=>requirePostPreparation(run,payload,[],"p1"))
  const task = tasks[0]!
  assert.deepEqual(editorPreparation([{...task,answer:"done"}],batch,run),{requests:[],internalCount:0})
  assert.deepEqual(editorPreparation([{...task,action:"PRIVATE"}],batch,run),{requests:[],internalCount:1})
})

test("Unverified facts marked internal or omit remain open editorial obligations, including in writer instructions",()=>{
  for (const disposition of ["internal","omit"] as const) {
    const {claim,payload,read} = fixture(disposition)
    const {tasks,requests,internalCount} = read()
    assert.equal(internalCount,1)
    assert.deepEqual(requests,[])
    assert.equal(tasks[0]!.owner,"editor")
    assert.equal(tasks[0]!.answer,null)
    assert.match(tasks[0]!.action,/ავტორი წყვეტს/)
    assert.doesNotMatch(tasks[0]!.action,/ამოიღეთ|ნუ მიანიშნებთ|მხოლოდ შიდა მითითებად/)
    assert.ok(tasks[0]!.action.includes(claim.text))
    assert.throws(()=>requirePostPreparation(run,payload,[],"p2"))
  }
})

test("No stale, ambiguous or unsupported decision can supply a question or clear evidence",()=>{
  for (const patch of [{key:"c2"},{ideaId:"another/c1"},{claimId:"claim-2"},{text:"შეცვლილი ტექსტი"},
    {disposition:"verified",ref:"no-proof"},{question:"რა ღირს ჩანთა?"},{question:"რომელი ჩანთა? "},
    {question:"რა ღირს ჩანთა? იხილეთ https://example.test."},{question:"რომელი ჩანთა? იხილეთ claim-1."}]) {
    const {read,decision} = fixture()
    Object.assign(decision,patch)
    const result = read()
    assert.equal(result.tasks[0]!.owner,"editor")
    assert.equal(result.tasks[0]!.answer,null)
    assert.deepEqual(result.requests,[])
  }
  const {read,decision,payload} = fixture()
  payload.outlineFacts!.decisions.push({...decision})
  assert.deepEqual(read().requests,[])
})

test("Specialist checks never turn into owner questions",()=>{
  for (const type of ["technical","safety","legal"] as const) {
    const {read,claim} = fixture()
    claim.type = type
    const result = read()
    assert.equal(result.tasks[0]!.owner,"specialist")
    assert.deepEqual(result.requests,[])
  }
})

test("The question and its explanation both need more than generic wording and must be safe for display",()=>{
  const why = "მკითხველს უნდა ავუხსნათ, როდის სჭირდება ნივთის ადგილზე მოტანა."
  assert.equal(validOwnerQuestion(question),true)
  assert.equal(validOwnerQuestion("შეგიძლიათ დაგვიდასტუროთ ეს ინფორმაცია? "+why),false)
  assert.equal(validOwnerQuestion("შეგიძლია გაგვიზიარო ინფორმაცია ან წყარო, რომლითაც ამ პოსტის დეტალებს გადავამოწმებთ? "+why),false)
  assert.equal(validOwnerQuestion("რომელი ნივთების შეფასება შეგიძლიათ ფოტოთი? ეს ინფორმაცია პოსტისთვის გვჭირდება."),false)
  assert.equal(validOwnerQuestion("რომელი ნივთების შეფასება შეგიძლიათ ფოტოთი? ეს პოსტის მომზადებაში დაგვეხმარება."),false)
  for (const unsafe of ["პაროლი","555 123 123","f2","web-ab123456","https://example.test"]) {
    assert.equal(validOwnerQuestion("რომელი ნივთების შეფასება შეგიძლიათ ფოტოთი "+unsafe+"? "+why),false)
  }
})

test("Legacy studio plans keep specific business questions and no generic proof request",()=>{
  const {payload,read,claim} = fixture()
  delete payload.outlineFacts
  assert.deepEqual(read().requests,[])
  assert.equal(read().tasks[0]!.owner,"editor")
  claim.type = "price"
  payload.outline!.posts[1]!.dayOffset = 3
  const result = read()
  assert.deepEqual(result.requests.map(r=>r.postKeys),[["p1"],["p2"]])
  assert.ok(result.requests.every(r=>r.text.includes("რა ფასი მოქმედებს და რა ვადით? ") && r.text.endsWith(".")))
})

test("A pre-change receipt stays bound to its actual rendition after optional editorial advice replaces a directive",()=>{
  const {payload,row,claim,read,decision}=fixture("omit")
  const [{revision:_,answer:__,needsMedia:___,...task}]=read().tasks as [ReturnType<typeof preparationView>[number]]
  task.action="ამოიღეთ ტექსტიდან და ვიზუალიდან. ირიბადაც ნუ მიანიშნებთ — „"+claim.text+"“"
  const posts=task.postKeys.map(k=>({outline:payload.outline!.posts[Number(k.slice(1))-1],copy:payload.copies[k],media:[]}))
  const old={id:run.id,ownerId:run.ownerId,brandId:run.brandId,version:run.version,week:run.week,task,sources:[row],posts}
  const text=JSON.stringify(old,(_,v)=> v && typeof v==="object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v)
  const revision=createHash("sha256").update(text).digest("hex")
  payload.preparationEvidence={[task.id]:{by:run.ownerId,text:"checked",at,revision}}
  assert.equal(read().tasks[0]?.answer,"checked")
  assert.doesNotMatch(read().tasks[0]!.action,/ამოიღეთ/)
  decision.disposition="internal"
  assert.equal(read().tasks[0]?.answer,null)
  decision.disposition="omit"
  payload.outline!.posts[0]!.title="Changed"
  assert.equal(read().tasks[0]?.answer,null)
})
