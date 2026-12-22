import test from "node:test"
import assert from "node:assert/strict"
import {JSDOM} from "jsdom"
import {act,createElement,StrictMode} from "react"
import {createRoot} from "react-dom/client"
import {StudyForm} from "../src/app/research/controls"

test("preview is free, binds the exact website, and keeps confirmation blocked until mismatch acknowledgement",async t=>{
  const {window}=new JSDOM("<div id='root'></div>",{url:"https://app.unda.pro/research"})
  const doc=window.document
  const calls:URLSearchParams[]=[]
  const item={url:"https://clay.ge/",title:"Clay",description:"ხელნაკეთი კერამიკა",heading:"სახელოსნო",
    icon:null,image:null,warning:"გადაამოწმე მისამართი",token:"bound-check"}
  let failure=false
  const globals={window,document:doc,navigator:window.navigator,self:window,IS_REACT_ACT_ENVIRONMENT:true,
    requestAnimationFrame:()=>0,
    async fetch(url:string,init:RequestInit){
      assert.equal(url,"/research/action")
      assert.equal(init.method,"POST")
      assert.ok(init.body instanceof URLSearchParams)
      calls.push(init.body)
      return failure?Response.json({message:"გადაამოწმე ვებსაიტი"},{status:422}):Response.json(item)
    }}
  const saved=Object.keys(globals).map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)] as const)
  for(const [key,value] of Object.entries(globals))Object.defineProperty(globalThis,key,{configurable:true,value})
  const root=createRoot(doc.getElementById("root")!)
  t.after(async()=>{
    await act(async()=>root.unmount())
    window.close()
    for(const [key,v] of saved)if(v)Object.defineProperty(globalThis,key,v);else Reflect.deleteProperty(globalThis,key)
  })
  const render=async(website:string)=>act(async()=>{
    root.render(createElement(StrictMode,null,createElement(StudyForm,{website,key:website})))
  })
  const settle=()=>act(async()=>{await new Promise(resolve=>setTimeout(resolve,12))})
  const click=async(selector:string)=>act(async()=>doc.querySelector<HTMLElement>(selector)!.click())
  const submit=()=>doc.querySelector<HTMLButtonElement>("button[type=submit]")!
  const form=()=>new window.FormData(doc.querySelector("form")!)
  await render("")
  await settle()
  assert.equal(calls.length,0)
  await render("clay.ge")
  assert.ok(submit().disabled)
  await settle()
  assert.equal(calls.length,1)
  assert.equal(calls[0]?.get("website"),"clay.ge")
  assert.equal(calls[0]?.get("action"),"preview")
  assert.equal(form().get("preview"),item.token)
  assert.match(doc.body.textContent??"",/ხელნაკეთი კერამიკა/)
  assert.ok(submit().disabled)
  await click("input[type=checkbox]")
  assert.equal(form().get("websiteVerified"),"yes")
  assert.equal(submit().disabled,false)
  await click(".cab-actions button[type=button]")
  assert.equal(form().get("preview"),null)
  assert.equal(doc.querySelector<HTMLInputElement>("input[inputmode=url]")?.value,"clay.ge")
  failure=true
  await click("button[type=submit]")
  await settle()
  assert.ok(submit().disabled)
  assert.ok(doc.querySelector("[role=alert]"))
  assert.equal(form().get("preview"),null)
  failure=false
  await click(".cab-alert button")
  await settle()
  assert.equal(form().get("websiteVerified"),null)
  assert.equal(form().get("preview"),item.token)
  assert.ok(calls.every(c=>c.get("action")==="preview"))
})
