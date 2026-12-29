import { test } from "node:test"
import assert from "node:assert/strict"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { consultWeeklyEditor } from "../src/application/weekly-planning/editor-dialogue"
import type { PostsBatch } from "../src/blueprints/social/weekly-planning/posts"
import { planningFixture, completePlanningFixture } from "./weekly-planning-fixture"
import { scheduleFixture, copyFixture } from "./weekly-posts-fixture"

async function example() {
  const run=await completePlanningFixture(await planningFixture())
  const outline=scheduleFixture()
  for(const p of outline.posts) p.channels=p.channels.slice(0,1)
  outline.posts[1]!.creativeDirectionKey="c2"
  const copies=Object.fromEntries(outline.posts.map((p,i)=>["p"+(i+1),{variants:[{...copyFixture().variants[0]!,caption:p.title}]}]))
  const batch:PostsBatch={
    runId:run.id,status:"ready",step:"ready",error:null,leaseUntil:null,approvedAt:null,updatedAt:run.updatedAt,
    payload:{studioReview:true,studioReviewed:true,outline,copies,repairs:1,
      editorial:{active:["facebook"],briefs:{creative:"PRIVATE",channels:{}},videoPaused:false,first:{},replies:{},
        selections:{c2:{purpose:"trust",directionKey:"d2",format:"image",producer:"illustrator",date:"2026-09-09",ideaKey:null,
          share:null,concept:"ორი ხედი",reaction:"შეადარებს ფოტოებს",signal:"შეკითხვა",visualPreview:"ორი ფოტო ერთმანეთის გვერდით."}}},
      review:{summary:"შემოწმდა",issues:[{postKey:"p3",severity:"blocking",message:"დასაზუსტებელია."}]},
      preparationEvidence:{proof:{by:"owner",at:run.createdAt,text:"PRIVATE RECEIPT",revision:"r1"}}},
  }
  return {run,batch}
}

const answer={decision:"answer",reply:"ამ გადაწყვეტილების მიზეზი ჩანაწერში არ ჩანს.",duration:"once",instruction:"",directions:[],assignments:[]}
const pass={result:"pass",response:""}
const target={postKey:"p2",fields:["caption"],brief:"აღწერისთვის დატოვე ერთი შეკითხვა."}
const edit={...answer,decision:"change",reply:"გთავაზობ უფრო მოკლე ვარიანტს.",instruction:"მეორე პოსტის ტექსტი უფრო მოკლე იყოს.",assignments:[target]}
const request={history:[],postKey:"p2",question:"ტექსტი ცოტა შეამოკლე."}
function model(results:unknown[],calls:BrandModelCall[]=[]):BrandReasoner {
  return async <T,>(c:BrandModelCall)=>{
    calls.push(c)
    assert.ok(results.length,"Unexpected call "+c.step)
    return results.shift() as T
  }
}

test("weekly editor sees the correct original concept, brief and copy, keeps a question informational and a clarification scoped",async()=>{
  const {run,batch}=await example()
  const before=structuredClone(batch)
  const calls:BrandModelCall[]=[]
  const result=await consultWeeklyEditor(run,batch,{...request,question:"რატომ შეიცვალა ჩანაფიქრი?",history:[
    {id:"1",stage:"outline",postKey:"p2",status:"done",question:"აქ რა იქნება?",reply:"ორი ფოტო."},
    {id:"2",stage:"copy",postKey:"p1",status:"done",question:"PRIVATE OTHER",reply:"OTHER"},
  ]},model([answer],calls))
  assert.deepEqual(result,{decision:"answer",reply:answer.reply})
  assert.equal(calls.length,1)
  const input=JSON.stringify(calls[0]!.input)
  for(const token of ["ორი ფოტო ერთმანეთის გვერდით.","ორი ხედი","აქ რა იქნება?",batch.payload.outline!.posts[1]!.visual.description,"შეფასების ნაბიჯი 2"])
    assert.ok(input.includes(token))
  assert.doesNotMatch(input,/PRIVATE|შეფასების ნაბიჯი 1|შეფასების ნაბიჯი 3/)
  assert.deepEqual(batch,before)
  for(const decision of ["clarify","strategy"] as const)
    assert.equal((await consultWeeklyEditor(run,batch,request,model([{...answer,decision}]))).decision,decision)
})

test("one author, one proposed caption, independent readback, other placements and all receipts unchanged",async()=>{
  const {run,batch}=await example()
  const before=structuredClone(batch)
  const calls:BrandModelCall[]=[]
  const revised={caption:"რა ჩანს ფოტოზე?"}
  const result=await consultWeeklyEditor(run,batch,request,model([edit,revised,pass],calls))
  assert.deepEqual(calls.map(c=>c.step),["weekly_editor_dialogue","post_writer_p2","weekly_editor_check"])
  assert.ok(!JSON.stringify(calls[1]!.input).includes(request.question))
  assert.ok(!JSON.stringify(calls[1]!.input).includes("შეფასების ნაბიჯი 3"))
  assert.deepEqual(batch,before)
  before.payload.copies.p2!.variants[0]!.caption=revised.caption
  assert.deepEqual(result.payload,before.payload)
  assert.equal(result.preview?.[0]?.text,revised.caption)
  assert.equal(result.permanent,false)
})

test("editor blocks cross-post edits, role escalation, leaked notes, and invalid input without changing a draft",async()=>{
  const {run,batch}=await example()
  const before=structuredClone(batch)
  for(const verdict of [
    {...edit,assignments:[{...target,postKey:"p1"}]},
    {...edit,duration:"standing"},
    {...edit,assignments:[{...target,fields:["script"]}]},
    {...edit,assignments:[{...target,brief:request.question}]},
    {...answer,assignments:[target]},
  ]) await assert.rejects(consultWeeklyEditor(run,batch,request,model([verdict])),/INVALID_EDITOR_REPLY/)
  await assert.rejects(consultWeeklyEditor(run,batch,{...request,postKey:"p002"},model([])),/EDITOR_UNKNOWN_POST/)
  await assert.rejects(consultWeeklyEditor(run,batch,request,model([edit,{caption:"სათაური",channel:"linkedin"}])),/INVALID_EDITOR_REPLY/)
  const no=await consultWeeklyEditor(run,batch,request,model([edit,{caption:"პროდუქტი უკვე გვაქვს."},{result:"clarify",response:"მარაგი დადასტურებულია?"}]))
  assert.deepEqual(no,{decision:"clarify",reply:"მარაგი დადასტურებულია?"})
  assert.deepEqual(batch,before)
})

test("outline scene revision leaves the original concept, source and all other placements intact",async()=>{
  const {run,batch}=await example()
  batch.status="running"
  batch.step="writing"
  batch.payload.studioPause=true
  batch.payload.copies={}
  const patch={visual:{preview:"დაზიანების ახლო ხედი.",description:"დახატე დაზიანების ახლო ხედი.",frames:["ახლო ხედი"]}}
  const v={...edit,assignments:[{...target,fields:["visual"],brief:"დაზიანება ახლო ხედით გამოყავი."}]}
  const changed=await consultWeeklyEditor(run,batch,{...request,question:"სურათზე უფრო მკაფიოდ ჩანდეს დაზიანება."},model([v,patch,pass]))
  assert.equal(changed.payload?.editorial?.selections?.c2?.visualPreview,patch.visual.preview)
  assert.equal(changed.payload?.editorial?.selections?.c2?.concept,"ორი ხედი")
  assert.deepEqual(changed.payload?.outline?.posts[0],batch.payload.outline?.posts[0])
  assert.equal(changed.payload?.outline?.posts[1]?.visual.source,"illustrative")
  assert.equal(changed.payload?.outline?.posts[1]?.visual.description,patch.visual.description)
  assert.notEqual(batch.payload.outline!.posts[1]!.visual.description,patch.visual.description)
  assert.deepEqual(changed.payload?.copies,{})
})

test("week-wide assignment revises only selected copies, while the plan can hold future preferences and retain IDs",async()=>{
  const {run,batch}=await example()
  const scope={history:[],question:"პირველი და მესამე დავამოკლოთ."}
  const v={...edit,assignments:["p1","p3"].map(postKey=>({...target,postKey}))}
  const result=await consultWeeklyEditor(run,batch,scope,model([v,{caption:"პირველი ხედი"},{caption:"კიდევ ერთი ხედი"},pass]))
  assert.deepEqual(result.payload?.copies.p2,batch.payload.copies.p2)
  assert.equal(result.payload?.copies.p3?.variants[0]?.caption,"კიდევ ერთი ხედი")
  const first={directionKey:"d1",direction:"დაზიანების ნიშნები",purpose:"მომხმარებელი დაინახავს დეტალებს",rationale:"აღწერა მარტივდება"}
  const input={history:[],question:"მომავალშიც უფრო ხშირად ვილაპარაკოთ დაზიანებებზე."}
  const plan=await consultWeeklyEditor(run,null,input,model([{...edit,duration:"standing",assignments:[],directions:[first]},pass]))
  assert.equal(plan.plan?.contentDirections[0]?.id,run.payload.plan!.contentDirections[0]?.id)
  assert.equal(plan.plan?.contentDirections[0]?.direction,first.direction)
  assert.deepEqual(plan.plan?.contentDirections.slice(1),run.payload.plan!.contentDirections.slice(1))
  assert.equal(plan.permanent,true)
  assert.equal(plan.payload,undefined)
})
