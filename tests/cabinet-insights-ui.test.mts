import assert from "node:assert/strict"
import test from "node:test"
import { createElement, act } from "react"
import { createRoot } from "react-dom/client"
import { JSDOM } from "jsdom"
import { OwnerInsights } from "../src/app/workspace/owner-insights"
import type { FollowerLocations } from "../src/blueprints/social/strategy/language"
import type { InquiryCase } from "../src/blueprints/social/strategy/small-account"

test("on demand cabinet form uses the authenticated cabinet path and retains drafts on conflicts",async t=>{
  const {window:w}=new JSDOM("<!doctype html><div id='root'></div>",{url:"https://app.unda.pro/cabinet"})
  const doc=w.document
  type Patch={followerLocations?:FollowerLocations[];inquiries?:InquiryCase[];expectedReviewedAt:string|null}
  const calls:Patch[]=[]
  let conflict=false, reads=0, refreshed=0, stamp:string|null=null
  const globals={window:w,document:doc,navigator:w.navigator,IS_REACT_ACT_ENVIRONMENT:true,self:w,
    FormData:w.FormData,fetch:async(path:string,{body,method}:{body:FormData;method:string})=>{
      assert.equal(path,"/cabinet/brand")
      assert.equal(method,"POST")
      assert.equal(body.get("id"),"brand")
      if(body.get("action")==="insights.read"){
        reads++
        return Response.json({week:body.get("week"),reviewedAt:stamp,followerLocations:calls[0]?.followerLocations??[],inquiries:[]})
      }
      assert.equal(body.get("action"),"insights.save")
      const data=JSON.parse(String(body.get("payload"))) as Patch
      assert.equal(data.expectedReviewedAt,stamp)
      calls.push(data)
      if(conflict)return Response.json({message:"კვირა შეიცვალა."},{status:409})
      stamp=new Date().toISOString()
      return Response.json({saved:true,reviewedAt:stamp})
    }}
  const originals=Object.keys(globals).map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)] as const)
  for(const [key,value] of Object.entries(globals))Object.defineProperty(globalThis,key,{configurable:true,value})
  const root=createRoot(doc.getElementById("root")!)
  t.after(async()=>{
    await act(async()=>root.unmount());w.close()
    for(const [key,d] of originals)if(d)Object.defineProperty(globalThis,key,d);else Reflect.deleteProperty(globalThis,key)
  })
  await act(async()=>root.render(createElement(OwnerInsights,{brandId:"brand",cabinet:true,onSave:()=>{refreshed++}})))
  assert.equal(reads,0)
  const byName=(name:string)=>doc.querySelector<HTMLInputElement>(`[name="${name}"]`)!
  const submit=async()=>act(async()=>doc.querySelector<HTMLButtonElement>("button[type=submit]")!.click())
  await act(async()=>{
    doc.querySelector("details")!.open=true
    await new Promise(resolve=>setTimeout(resolve,20))
  })
  assert.equal(reads,1)
  byName("url").value="https://www.instagram.com/example/"
  byName("countries").value="Georgia 42,8"
  byName("asOf").value="2025-01-01"
  byName("confirmed").checked=true
  await submit()
  assert.equal(calls[0]?.followerLocations?.[0]?.countries[0]?.value,42.8)
  assert.equal(refreshed,1)
  assert.equal(reads,2)
  const tab=doc.querySelector<HTMLSelectElement>('select:has(option[value="case"])')!
  await act(async()=>{tab.value="case";tab.dispatchEvent(new w.Event("change",{bubbles:true}))})
  byName("product").value="ნამუშევარი"
  byName("summary").value="@wrong"
  await submit()
  assert.equal(calls.length,1)
  conflict=true
  byName("summary").value="რამდენია სრული სიგანე?"
  await submit()
  assert.equal(refreshed,1)
  assert.match(calls[1]?.inquiries?.[0]?.contactRef??"",/^contact-[a-f0-9]{32}$/)
  assert.equal(doc.querySelector('[role="alert"]')?.textContent,"კვირა შეიცვალა.")
  assert.equal(byName("summary").value,"რამდენია სრული სიგანე?")
})
