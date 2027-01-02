import assert from "node:assert/strict"
import test from "node:test"
import type { PlanningRun } from "../src/blueprints/social/weekly-planning/model"
import type { PostsBatch, PostAsset } from "../src/blueprints/social/weekly-planning/posts"
import type { BrandModelCall } from "../src/infrastructure/models/brand-reasoning"
import { reviewMaterialQuestions } from "../src/application/weekly-planning/material-questions"
import { preparationView, recordPreparation } from "../src/application/weekly-planning/preparation"
import { editorPreparation } from "../src/lib/brand/editor-preparation"
import { copyFixture, scheduleFixture } from "./weekly-posts-fixture"

const run={id:"sample",version:3,week:"2027-04-05",brandId:"brand",ownerId:"owner",payload:{
  priority:"CONFIDENTIAL CLIENT INSTRUCTION",
  basis:{payload:{understanding:{summary:"გამოფენა",offers:[]},input:{language:"ka",website:"https://example.test"}}}
}} as unknown as PlanningRun
function setup(authentic=true):PostsBatch{
  const outline=scheduleFixture()
  const post=outline.posts[0]!
  outline.posts=[post]
  post.channels=[post.channels[0]!]
  post.visual.source="client_original"
  post.visual.description="PRIVATE FRAME სამაგრის ესკიზი"
  post.title=authentic?"არქივის პირველი აფიშა":"ქაღალდის ქალაქი"
  post.visual.frames=[authentic?"ნამდვილი ფოტო — არქივის პირველი აფიშა":"ქაღალდისგან აწყობილი სახლები"]
  const copy=copyFixture()
  copy.variants.length=1
  copy.variants[0]!.caption=authentic?"რა ეწერა გამოფენის პირველ აფიშაზე?":"წერილმა სახლში დაიგვიანა."
  return {runId:run.id,status:"ready",step:"ready",approvedAt:null,leaseUntil:null,error:null,updatedAt:"2027-04-05",
    payload:{outline,copies:{p1:copy},studioReview:true,review:{summary:"draft",issues:[]},repairs:0,
      editorial:{active:["facebook"],videoPaused:false,briefs:{creative:"PRIVATE BRIEF",channels:{}},first:{},replies:{},
        authorWeek:{version:1,previous:[],sketches:{},reflections:{},pages:{}}}}}
}
const view=(b:PostsBatch,assets:PostAsset[]=[])=>editorPreparation(preparationView(run,b.payload,assets),b,run)
const answer={id:"m1",reason:"პირველი გამოფენის თარიღს მკითხველი თვითონ აღმოაჩენს აფიშაზე.",question:"ხომ არ შემოგრჩა იმ პირველი აფიშის ფოტო?"}
const asset:PostAsset={id:"asset",postKey:"p1",name:"photo.jpg",width:500,height:500,slot:0}
const noCall=async<T,>():Promise<T>=>{throw Error("Unexpected model request")}

test("a visual task stays with the team by default, without weakening any source or permission check",async()=>{
  const b=setup(false)
  const initial=structuredClone(b)
  await reviewMaterialQuestions(run,b,[],noCall)
  const request=view(b).requests[0]!
  assert.equal(request.teamMaterial,true)
  assert.equal(request.photo?.illustration,true)
  assert.equal(request.photo?.website,true)
  assert.doesNotMatch(request.text,/უფლება|ატვირთ|ახლოდან|ორიგინალი|PRIVATE|\?/)
  assert.deepEqual(b,initial)
  const task=preparationView(run,b.payload,[]).find(t=>t.id==="p1-original")!
  assert.equal(task.needsMedia,true)
  assert.equal(recordPreparation(run,b.payload,[],task.revision,"editor answered"),null)
  assert.equal(view(b,[asset]).requests[0]?.photo,undefined)
  assert.equal(view(b,[asset]).requests[0]?.teamMaterial,true)
  assert.equal(preparationView(run,b.payload,[asset])[0]?.answer,null)
  await reviewMaterialQuestions(run,setup(),[asset],noCall)
  const blocked=setup()
  blocked.payload.review!.issues=[{postKey:"p1",severity:"blocking",message:"pending"}]
  await reviewMaterialQuestions(run,blocked,[],noCall)
  const old=setup()
  delete old.payload.editorial!.authorWeek
  await reviewMaterialQuestions(run,old,[],noCall)
  assert.equal(view(old).requests[0]?.teamMaterial,undefined)
})

test("only an intentional, specific editorial question reaches the owner and expires with its draft",async()=>{
  const b=setup()
  const before=structuredClone(b)
  await reviewMaterialQuestions(run,b,[],async<T,>(call:BrandModelCall)=>{
    assert.match(call.prompt,/Zero questions/)
    assert.doesNotMatch(JSON.stringify(call.input),/PRIVATE|CONFIDENTIAL|https|asset/)
    assert.deepEqual(call.validate!({asks:[]}),[])
    assert.deepEqual(call.validate!({asks:[answer]}),[])
    for(const asks of [[answer,answer],[{...answer,id:"m2"}],[{...answer,question:"შეგიძლია ატვირთო ფოტო?"}],
      [{...answer,reason:answer.reason+" CONFIDENTIAL CLIENT INSTRUCTION"}],[{...answer,question:"დამიდასტურებ გამოყენების უფლებას?"}]]){
      assert.ok(call.validate!({asks}).length)
    }
    return {asks:[answer]} as T
  })
  const request=view(b).requests[0]!
  assert.equal(request.teamMaterial,false)
  assert.equal(request.photo?.illustration,false)
  assert.ok(request.text.endsWith(answer.reason+" "+answer.question))
  assert.equal(view(b,[asset]).requests[0]?.teamMaterial,true)
  assert.deepEqual(b.payload.copies,before.payload.copies)
  assert.deepEqual(b.payload.outline,before.payload.outline)
  assert.equal(b.approvedAt,null)
  b.payload.copies.p1!.variants[0]!.caption+=" სხვა ტექსტი"
  assert.equal(view(b).requests[0]?.teamMaterial,true)
  assert.ok(!view(b).requests[0]?.text.includes(answer.question))
})

test("silence, malformed choices and foreign replies never invent an owner request",async()=>{
  for(const reply of [{asks:[]},{asks:[{...answer,id:"foreign"}]},{asks:[{...answer,question:"ეს არის მითითება."}]},{}]){
    const b=setup()
    await reviewMaterialQuestions(run,b,[],async<T,>()=>reply as T)
    assert.equal(view(b).requests[0]?.teamMaterial,true)
    assert.equal(preparationView(run,b.payload,[])[0]?.needsMedia,true)
  }
})
