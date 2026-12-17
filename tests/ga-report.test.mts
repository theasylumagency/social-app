import test,{type TestContext} from "node:test"
import assert from "node:assert/strict"
import {JSDOM} from "jsdom"
import {act,createElement} from "react"
import {GATagCheck} from "../src/app/cabinet/ga-check"
import {GAReport} from "../src/app/cabinet/ga-report"

const initial={brandId:"a",host:"first.example",from:"2026-11-24",to:"2026-11-30"}
const totals={sessions:80,social:12,engaged:35,leads:0,purchases:null,partial:true}
async function setup(t:TestContext){
  const {window}=new JSDOM("<!doctype html><div id='root'></div>",{url:"https://app.unda.pro/cabinet"})
  const document=window.document
  const calls:{url:string;init:RequestInit;respond:(response:Response)=>void}[]=[]
  const globals={window,document,navigator:window.navigator,self:window,IS_REACT_ACT_ENVIRONMENT:true,
    fetch:(url:string,init:RequestInit)=>new Promise<Response>(respond=>calls.push({url,init,respond}))}
  const old=Object.keys(globals).map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)] as const)
  for(const [k,value] of Object.entries(globals))Object.defineProperty(globalThis,k,{configurable:true,value})
  const {createRoot}=await import("react-dom/client")
  const root=createRoot(document.getElementById("root")!)
  t.after(async()=>{
    await act(async()=>root.unmount());window.close()
    for(const [k,d] of old)if(d)Object.defineProperty(globalThis,k,d);else Reflect.deleteProperty(globalThis,k)
  })
  const render=async(changes:Partial<typeof initial>={})=>act(async()=>root.render(createElement(GAReport,{...initial,...changes})))
  const respond=async(index:number,data:unknown=totals,status=200)=>act(async()=>{
    calls[index]!.respond(Response.json(data,{status}))
  })
  const values=()=>Array.from(document.querySelectorAll("dd"),d=>d.textContent)
  const mountCheck=()=>act(async()=>root.render(createElement(GATagCheck,{brand:"a",link:"link-id"})))
  return {document,render,calls,respond,values,mountCheck}
}

test("the GA report uses the selected brand and dates and distinguishes zero from unknown",async t=>{
  const {document,render,calls,respond,values}=await setup(t)
  await render()
  const {url,init}=calls[0]!
  assert.equal(url,"/cabinet/brand")
  assert.equal(init.method,"POST")
  assert.equal(init.cache,"no-store")
  assert.deepEqual(Object.fromEntries((init.body as FormData).entries()),{id:"a",from:initial.from,to:initial.to,action:"ga.report"})
  assert.equal(document.querySelector("[aria-live]")!.getAttribute("aria-busy"),"true")
  await respond(0)
  assert.deepEqual(values(),["12","80","35","0","—"])
  assert.match(document.body.textContent,/სოციალური ქსელებიდან/)
  assert.match(document.body.textContent,/მთელ საიტს/)
  assert.match(document.body.textContent,/UTC/)
  assert.match(document.body.textContent,/მიუწვდომელია/)
  assert.equal(document.querySelector("[aria-live]")!.getAttribute("aria-busy"),"false")
})

test("changing dates, host or brand clears statistics and ignores a late result",async t=>{
  const {document,render,calls,respond,values}=await setup(t)
  await render()
  await respond(0)
  await render({from:initial.to})
  assert.equal(document.querySelectorAll("time").length,1)
  assert.deepEqual(values(),[])
  assert.equal((calls[1]!.init.body as FormData).get("from"),initial.to)
  await render({brandId:"b",host:"new.example",from:initial.to})
  assert.ok(calls[1]!.init.signal?.aborted)
  await respond(2,{...totals,social:1})
  await respond(1)
  assert.equal(values()[0],"1")
  assert.doesNotMatch(document.body.textContent,/first\.example/)
  await render({brandId:"b",host:"changed.example",from:initial.to})
  assert.deepEqual(values(),[])
  assert.equal(calls.length,4)
})

test("temporary errors offer retry, permissions failures link to website connections",async t=>{
  const {document,render,calls,respond,values}=await setup(t)
  await render()
  await respond(0,{},503)
  await act(async()=>document.querySelector("button")!.click())
  assert.equal(calls.length,2)
  await respond(1)
  assert.equal(values()[0],"12")
  for(const [index,status] of [[2,403],[3,409]] as const){
    await render({brandId:String(index)})
    await respond(index,{},status)
    assert.deepEqual(values(),[])
    assert.equal(document.querySelector("a")?.getAttribute("href"),"/cabinet?tab=connections#website")
  }
})

test("current connection verification is user initiated and never sends a tag or URL from the browser",async t=>{
  const {document,calls,respond,mountCheck}=await setup(t)
  await mountCheck()
  assert.equal(calls.length,0)
  const button=document.querySelector("button")!
  const click=()=>act(async()=>button.click())
  const text=()=>document.querySelector('[role="status"]')!.textContent
  await click()
  assert.equal(button.disabled,true)
  assert.equal(calls[0]!.url,"/cabinet/brand")
  assert.equal(calls[0]!.init.method,"POST")
  assert.deepEqual(Object.fromEntries(calls[0]!.init.body as URLSearchParams),{action:"ga.verify",id:"a",link:"link-id"})
  await respond(0,{tagMatch:"exact",measurementId:"G-ABCDEF1234"})
  assert.equal(button.disabled,false)
  assert.match(text(),/ემთხვევა/)
  assert.match(text(),/G-ABCDEF1234/)
  await click()
  assert.equal(text(),"")
  await respond(1,{tagMatch:"unknown",measurementId:null})
  assert.match(text(),/ვერ შევძელით/)
  await click()
  await respond(2,{},403)
  assert.match(text(),/ნებართვა/)
  await click()
  await respond(3,{},503)
  assert.match(text(),/მოგვიანებით/)
})
