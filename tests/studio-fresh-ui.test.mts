import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { JSDOM } from "jsdom"
import { ResearchStudio } from "../src/app/cabinet/research-studio"
import type { StudioSnapshot } from "../src/lib/brand/studio-model"

test("fresh cycle requires explicit owner consent, carries only the current token, and the archive is read-only",async t=>{
  const {window:w}=new JSDOM("<div id='root'></div>",{url:"https://app.unda.pro/cabinet?tab=brand"})
  const doc=w.document, calls:FormData[]=[]
  const first:StudioSnapshot={week:"2026-12-28",token:"one",canStartFresh:true,
    study:{id:"s",revision:1,status:"confirmed",summary:"",questions:[],prices:0,goals:[],error:null},
    strategy:{id:"d",revision:1,status:"approved",objective:"",rationale:"",error:null},
    plan:{id:"w",version:1,status:"ready",objective:"",directions:[],error:null},
    posts:{status:"ready",tasks:[],notes:[],error:null,items:[]}}
  const next:StudioSnapshot={week:first.week,token:"two",study:{...first.study!,id:"new",status:"ready"},
    strategy:null,plan:null,posts:null,earlierCycle:{week:first.week,weeklyGoal:"წინა კვირის მიზანი",
      strategy:{objective:"წინა მიზანი",rationale:"წინა დასაბუთება"}}}
  const globals={window:w,self:w,document:doc,navigator:w.navigator,FormData:w.FormData,IS_REACT_ACT_ENVIRONMENT:true,
    async fetch(url:string,{body}:{body:FormData}){
      assert.equal(url,"/cabinet/brand")
      calls.push(body)
      return Response.json(body.get("action")==="studio.fresh" ? next : first)
    }}
  const old=Object.keys(globals).map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)] as const)
  for(const [k,v] of Object.entries(globals))Object.defineProperty(globalThis,k,{value:v,configurable:true})
  const root=createRoot(doc.getElementById("root")!)
  t.after(async()=>{
    await act(async()=>root.unmount())
    w.close()
    for(const [k,v] of old)if(v)Object.defineProperty(globalThis,k,v);else Reflect.deleteProperty(globalThis,k)
  })
  await act(async()=>root.render(createElement(ResearchStudio,{brandId:"rodo",tab:"brand",enabled:true,inline:true})))
  await act(async()=>{await new Promise(r=>setTimeout(r,50))})
  const click=(selector:string)=>act(async()=>{const el=doc.querySelector<HTMLElement>(selector);assert.ok(el,selector);el.click()})
  await click("[data-fresh] summary")
  await click("[data-fresh] button")
  assert.deepEqual(calls.map(f=>f.get("action")),["studio.read"])
  await click("[data-fresh] input")
  await click("[data-fresh] button")
  assert.equal(calls.length,2)
  assert.deepEqual(Object.fromEntries(calls[1]!),{id:"rodo",action:"studio.fresh",archive:"yes",expected:"one"})
  assert.equal(doc.querySelector("[data-fresh]"),null)
  await click("[data-earlier-cycle] summary")
  assert.match(doc.querySelector("[data-earlier-cycle]")!.textContent!,/წინა მიზანი/)
  assert.equal(doc.querySelector("[data-earlier-cycle] form,[data-earlier-cycle] button"),null)
  assert.equal(calls.length,2)
})
