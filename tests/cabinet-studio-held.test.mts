import test from "node:test"
import assert from "node:assert/strict"
import type {Pool} from "pg"
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { JSDOM } from "jsdom"
import { ResearchStudio } from "../src/app/cabinet/research-studio"
import { cabinetStudio } from "../src/infrastructure/postgres/cabinet-studio-store"
import { heldDrafts, type StudioSnapshot } from "../src/lib/brand/studio-model"
import { emptyPosts, type PostsBatch } from "../src/blueprints/social/weekly-planning/posts"
import { creativeFixture } from "./creative-fixture"
import { scheduleFixture, copyFixture } from "./weekly-posts-fixture"

function heldBatch(): PostsBatch {
  return { runId:"run", status:"ready", step:"ready", approvedAt:null, leaseUntil:null, error:null,
    updatedAt:"2026-12-26T00:00:00Z", payload:{
      ...emptyPosts(), creative:{...creativeFixture(),mode:"directed",directions:[]},
      outline:{...scheduleFixture(),posts:[]}, review:{summary:"",issues:[]},
      heldConcepts:[{key:"c123",channel:"facebook",reason:"neither"}],
    } }
}

test("studio exposes held reasons without slot IDs and never offers ineligible retries",()=>{
  const batch = heldBatch()
  assert.deepEqual(heldDrafts(batch,true),{items:[{channel:"facebook",reason:"neither"}],canRetry:true})
  assert.equal(heldDrafts(batch,false)?.canRetry,false)
  assert.equal(heldDrafts({...batch,approvedAt:batch.updatedAt},true)?.canRetry,false)
  assert.equal(heldDrafts({...batch,status:"running"},true),undefined)
  for (const change of [{outlineOnly:true},{creative:null},{heldConcepts:[]}])
    assert.equal(heldDrafts({...batch,payload:{...batch.payload,...change}},true),undefined)
  batch.payload.outline = scheduleFixture()
  assert.equal(heldDrafts(batch,true)?.canRetry,false)
  batch.payload.copies = {p1:copyFixture(),p2:copyFixture(),p3:copyFixture()}
  assert.equal(heldDrafts(batch,true)?.canRetry,true)
  batch.payload.review!.issues.push({severity:"blocking",postKey:"p1",message:"blocked"})
  assert.equal(heldDrafts(batch,true)?.canRetry,false)
})

test("an unauthorized studio retry is rejected before loading or dispatching work",async t=>{
  const mode = process.env.BILLING_MODE
  t.after(()=>{ if (mode===undefined) delete process.env.BILLING_MODE; else process.env.BILLING_MODE=mode })
  process.env.BILLING_MODE="flitt-sandbox"
  const seen:unknown[]=[]
  const pool={query:async (_sql:string,args:unknown[])=>{ seen.push(args); return {rows:[]} }} as unknown as Pool
  const form = new FormData()
  form.set("id","brand"); form.set("action","studio.retry-held"); form.set("expected","stale")
  const response=await cabinetStudio(pool,"owner",form,()=>assert.fail("unauthorized dispatch"))
  assert.equal(response.status,403)
  assert.deepEqual(seen,[["owner","brand"]])
})

test("all-held studio warns before use and posts only a user-triggered, versioned retry",async t=>{
  const view:StudioSnapshot={week:"2026-12-21",token:"fresh",
    study:{id:"s",revision:1,status:"confirmed",summary:"",questions:[],prices:0,goals:[],error:null},
    strategy:{id:"a",revision:1,status:"approved",objective:"",rationale:"",error:null},
    plan:{id:"run",version:1,status:"ready",objective:"",directions:[],error:null},
    posts:{status:"ready",items:[],tasks:[],notes:[],error:null,held:heldDrafts(heldBatch(),true)!}}
  const dom = new JSDOM("<!doctype html><div id='root'></div>",{url:"http://localhost"})
  const calls:unknown[]=[]
  const globals = { window:dom.window, document:dom.window.document, navigator:dom.window.navigator,
    FormData:dom.window.FormData, IS_REACT_ACT_ENVIRONMENT:true, fetch:async (_path:string,init:RequestInit)=>{
      calls.push(Object.fromEntries((init.body as FormData).entries()))
      return Response.json(view)
    } }
  const originals = Object.keys(globals).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)] as const)
  for (const [key,value] of Object.entries(globals)) Object.defineProperty(globalThis,key,{configurable:true,value})
  const container=dom.window.document.getElementById("root")!
  const root=createRoot(container)
  t.after(async()=>{
    await act(async()=>root.unmount())
    dom.window.close()
    for (const [key,d] of originals) { if(d) Object.defineProperty(globalThis,key,d); else Reflect.deleteProperty(globalThis,key) }
  })
  await act(async()=>root.render(createElement(ResearchStudio,{brandId:"brand",tab:"content",enabled:true})))
  assert.equal(calls.length,0)
  await act(async()=>container.querySelector("button")!.click())
  await act(async()=>{ await new Promise(r=>setTimeout(r,10)) })
  assert.deepEqual(calls,[{action:"studio.read",id:"brand"}])
  assert.match(container.textContent!,/გადადებულია 1 ჩანაფიქრი/)
  assert.match(container.textContent!,/შეიძლება ხარჯი გამოიწვიოს/)
  view.posts!.held!.canRetry=false
  await act(async()=>container.querySelector<HTMLButtonElement>("button[type=submit]")!.click())
  assert.equal(calls.length,2)
  assert.deepEqual(calls[1],{action:"studio.retry-held",expected:"fresh",id:"brand"})
  assert.equal(container.querySelector("button[type=submit]"),null)
})
