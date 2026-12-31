import assert from "node:assert/strict"
import test from "node:test"
import { JSDOM } from "jsdom"
import { act, createElement, type ContextType } from "react"
import { EditorContext, EditorHead } from "../src/app/cabinet/weekly-dialogue"
import { consultWeeklyEditor } from "../src/application/weekly-planning/editor-dialogue"
import type { PostsBatch } from "../src/blueprints/social/weekly-planning/posts"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { completePlanningFixture, planningFixture } from "./weekly-planning-fixture"
import { copyFixture, scheduleFixture } from "./weekly-posts-fixture"

const price={text:"Facebook · ჩანთა\nრა ფასი მოქმედებს? თანხა შეთავაზებისთვის გვჭირდება.",postKeys:["p2"]}
const stock={text:"Facebook · ჩანთა\nარის ჩანთა მარაგში? ხელმისაწვდომობა დასაზუსტებელია.",postKeys:["p2"]}
const other={text:"Instagram · საფულე\nრა ღირს საფულე?",postKeys:["p1"]}
const photo={text:"ფოტოები",postKeys:["p2"],photo:{id:"private-photo-id",website:true,illustration:false}}
const requests=[price,stock,other,photo]
const question="დიახ, გვაქვს."

test("Answer opens the post conversation and submits only an index alongside the owner's words and post key",async t=>{
  const dom=new JSDOM("<div id='root'></div>",{url:"https://example.test/"})
  const globals={window:dom.window,document:dom.window.document,IS_REACT_ACT_ENVIRONMENT:true}
  for(const [key,value] of Object.entries(globals)){
    const before=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{configurable:true,value})
    t.after(()=>{if(before)Object.defineProperty(globalThis,key,before);else Reflect.deleteProperty(globalThis,key)})
  }
  const {createRoot}=await import("react-dom/client")
  const root=createRoot(document.getElementById("root")!)
  const sent:FormData[]=[]
  const controls:NonNullable<ContextType<typeof EditorContext>>={
    desk:{stage:"copy",writable:true,requests,internalCount:0,turns:[
      {id:"prior",stage:"copy",postKey:"p2",status:"done",question:"რომელი ჩანთა?",reply:"ყავისფერი ჩანთა."},
      {id:"unrelated",stage:"copy",postKey:"p1",status:"done",question:"რომელი საფულე?",reply:"შავი საფულე."},
    ]},
    prefix:"example",brand:"brand",approved:false,disabled:false,problem:undefined,
    sendingPhoto:undefined,failedPhoto:undefined,sendingTexts:false,failedTexts:false,
    sendingRecheck:false,failedRecheck:false,refresh:()=>{},send:(cmd,fields)=>{assert.equal(cmd,"editor");sent.push(fields)}
  }
  try{
    await act(()=>root.render(createElement(EditorContext.Provider,{value:controls},createElement(EditorHead))))
    const panel=document.getElementById("example-request-1")!
    assert.equal(document.querySelectorAll(".we-requests .rs-exchange").length,0)
    await act(()=>panel.querySelector("button")!.click())
    assert.match(panel.textContent,/ყავისფერი ჩანთა/)
    assert.doesNotMatch(panel.textContent,/შავი საფულე/)
    assert.equal(document.querySelector("#example-chat .rs-talk-toggle")!.getAttribute("aria-expanded"),"false")
    const input=panel.querySelector("textarea")!
    await act(()=>{
      input.value=question
      input.dispatchEvent(new dom.window.Event("input",{bubbles:true}))
    })
    assert.equal(sent.length,0)
    await act(()=>panel.querySelector<HTMLButtonElement>("button[type=submit]")!.click())
    assert.deepEqual(sent.map(form=>Object.fromEntries(form)),[{comment:question,postKey:"p2",answerIndex:"1"}])
  }finally{
    await act(()=>root.unmount())
    dom.window.close()
  }
})

async function fixture(){
  const run=await completePlanningFixture(await planningFixture())
  const batch:PostsBatch={runId:run.id,status:"ready",step:"ready",error:null,leaseUntil:null,approvedAt:null,updatedAt:run.updatedAt,
    payload:{outline:scheduleFixture(),copies:{p1:copyFixture(),p2:copyFixture(),p3:copyFixture()},repairs:0,review:null}}
  const calls:BrandModelCall[]=[]
  const reason:BrandReasoner=async <T,>(call:BrandModelCall)=>{
    calls.push(call)
    return {decision:"answer",reply:"მადლობა, მარაგის შესახებ ინფორმაციას ჯერ გადავამოწმებთ.",duration:"once",instruction:"",assignments:[],directions:[]} as T
  }
  return {run,batch,calls,reason}
}

test("A brief answer targets one current question without promoting a claim or creating an approval",async()=>{
  const {run,batch,calls,reason}=await fixture()
  const before=structuredClone(batch)
  const result=await consultWeeklyEditor(run,batch,{question,history:[],postKey:"p2",requests,answerTo:stock},reason)
  assert.equal(calls.length,1)
  const call=calls[0]!
  const input=call.input as {ownerQuestions:unknown;answering:boolean;question:string;placements:{postKey:string}[]}
  assert.equal(input.question,question)
  assert.equal(input.answering,true)
  assert.deepEqual(input.ownerQuestions,[stock])
  assert.deepEqual(input.placements.map(p=>p.postKey),["p2"])
  assert.match(call.prompt,/unverified context/)
  assert.equal(result.decision,"answer")
  assert.equal(result.payload,undefined)
  assert.deepEqual(batch,before)
})

test("Ordinary messages get only open owner-facing text in scope, without photo metadata or private task fields",async()=>{
  const {run,batch,calls,reason}=await fixture()
  const open=[{...price,claim:"private-claim",action:"internal-note"},stock,other,photo]
  await consultWeeklyEditor(run,batch,{question,history:[],postKey:"p2",requests:open},reason)
  await consultWeeklyEditor(run,batch,{question,history:[],requests:open},reason)
  const [post,week]=calls.map(c=>c.input as {ownerQuestions:unknown;answering:boolean})
  assert.deepEqual(post?.ownerQuestions,[price,stock])
  assert.equal(post?.answering,false)
  assert.deepEqual(week?.ownerQuestions,[price,stock,other])
  assert.doesNotMatch(JSON.stringify(calls.map(c=>c.input)),/private-claim|internal-note|private-photo-id/)
})

test("A stale, misdirected or photo question cannot be used as a text reply",async()=>{
  const {run,batch,calls,reason}=await fixture()
  for(const answerTo of [other,photo,{...stock,text:"ძველი შეკითხვა"}]){
    await assert.rejects(consultWeeklyEditor(run,batch,{question,history:[],postKey:"p2",requests,answerTo},reason),/EDITOR_UNKNOWN_QUESTION/)
  }
  assert.equal(calls.length,0)
})

test("A shared question includes only its named placements",async()=>{
  const {run,batch,calls,reason}=await fixture()
  const shared={...stock,postKeys:["p1","p2"]}
  await consultWeeklyEditor(run,batch,{question,history:[],requests:[shared,other],answerTo:shared},reason)
  const input=calls[0]!.input as {ownerQuestions:unknown;placements:{postKey:string}[]}
  assert.deepEqual(input.ownerQuestions,[shared])
  assert.deepEqual(input.placements.map(p=>p.postKey),["p1","p2"])
})
