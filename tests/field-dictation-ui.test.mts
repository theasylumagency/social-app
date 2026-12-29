import test from "node:test"
import assert from "node:assert/strict"
import { createElement as h, StrictMode, useState, act, useRef } from "react"
import { JSDOM } from "jsdom"
import { Dictation, FieldDictation } from "../src/app/dictation"

test("Georgian dictation is explicit, scoped to one field and never submits a form", async t=>{
  const {window:w}=new JSDOM("<div id='root'></div>", {url:"https://app.unda.pro/cabinet"})
  const doc=w.document
  const globals={window:w,document:doc,navigator:w.navigator,IS_REACT_ACT_ENVIRONMENT:true}
  const original=Object.keys(globals).map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)] as const)
  for(const [key,value] of Object.entries(globals))Object.defineProperty(globalThis,key,{configurable:true,value})
  const {createRoot}=await import("react-dom/client")
  const root=createRoot(doc.getElementById("root")!)
  t.after(async()=>{
    await act(async()=>root.unmount())
    w.close()
    for(const [key,d] of original)if(d)Object.defineProperty(globalThis,key,d);else Reflect.deleteProperty(globalThis,key)
  })
  let submits=0, starts=0
  const sessions:Mic[]=[]
  class Mic {
    lang=""
    aborted=false
    stopped=false
    start(){starts++;sessions.push(this)}
    stop(){this.stopped=true}
    abort(){this.aborted=true}
    onresult!:(e:{results:Array<{transcript:string}[]>})=>void
    onerror!:(e:{error:string})=>void
    onend!:()=>void
    hear(text:string){this.onresult({results:[[{transcript:text}]]})}
    done(text:string){this.hear(text);this.onend()}
  }
  function Form(){
    const [value,setValue]=useState("მაღაზია დღეს იხსნება")
    const inline=useRef<HTMLTextAreaElement>(null)
    return h("form",{onSubmit:e=>{e.preventDefault();submits++}},
      h("label",null,"ტექსტი",h("textarea",{name:"body",value,onChange:e=>setValue((e.currentTarget as HTMLTextAreaElement).value)})),
      h("output",null,value),
      h("textarea",{name:"comment",ref:inline,"data-dictation-inline":""}),
      h(Dictation,{target:inline,variant:"discussion"}),
      h("button",{type:"submit"},"send"))
  }
  await act(async()=>root.render(h(StrictMode,null,h(FieldDictation),h(Form))))
  const focus=async(field:HTMLElement)=>act(async()=>field.focus())
  const click=async(selector=".ud-mic")=>act(async()=>{
    const button=doc.querySelector<HTMLButtonElement>(selector)
    assert.ok(button,selector)
    button.click()
  })
  const latest=()=>sessions.at(-1)!
  const say=async(words:string)=>act(async()=>latest().done(words))
  const text=doc.querySelector("textarea")!
  await focus(text)
  assert.equal(starts,0)
  await click()
  assert.match(doc.querySelector(".ud-panel .ud-notice")!.textContent!,/კლავიატურის/)
  Object.assign(w,{webkitSpeechRecognition:Mic})
  text.setSelectionRange(8,12)
  await click()
  assert.equal(starts,1)
  assert.equal(latest().lang,"ka-GE")
  await act(async()=>latest().hear("ხვალ"))
  await click()
  assert.equal(latest().stopped,true)
  await act(async()=>latest().onend())
  assert.equal(text.value,"მაღაზია ხვალ იხსნება")
  assert.equal(doc.querySelector("output")!.textContent,text.value)
  assert.equal(text.selectionStart,12)
  await click()
  await click(".ud-dismiss")
  assert.equal(latest().aborted,true)
  await say("დაგვიანებული პასუხი")
  assert.equal(text.value,"მაღაზია ხვალ იხსნება")
  await click()
  await act(async()=>latest().onerror({error:"not-allowed"}))
  assert.match(doc.querySelector(".ud-panel .ud-notice")!.textContent!,/წვდომა/)
  await click()
  await act(async()=>text.dispatchEvent(new w.Event("input",{bubbles:true})))
  assert.ok(latest().aborted)
  await click()
  const form=doc.querySelector("form")!
  await act(async()=>{form.requestSubmit()})
  assert.equal(submits,0)
  assert.ok(latest().aborted)
  await click()
  const inline=doc.querySelector<HTMLTextAreaElement>("[name=comment]")!
  await focus(inline)
  assert.equal(latest().aborted,true)
  assert.equal(doc.querySelectorAll(".ud-mic").length,0)
  await click(".dc-voice")
  await say("ახალი მიზანი")
  assert.equal(inline.value,"ახალი მიზანი")
  for(const attrs of [{type:"password"},{name:"newPassword"},{autocomplete:"one-time-code"},{name:"otp"},{name:"pin"},{autocomplete:"cc-number"},{type:"checkbox"},{readOnly:true}]){
    const input=Object.assign(doc.createElement("input"),attrs)
    form.append(input)
    await focus(input)
    assert.equal(doc.querySelector(".ud-mic"),null)
  }
  for(const [type,words,result] of [["url","rodo წერტილი ge","rodo.ge"],["email","info @ rodo . ge","info@rodo.ge"],["tel","+9951234","+9951234"]] as const){
    const input=Object.assign(doc.createElement("input"),{type})
    form.append(input)
    await focus(input)
    await click()
    await say(words)
    assert.equal(input.value,result)
    input.maxLength=1
    await click()
    await say("გრძელი")
    assert.equal(input.value,result)
  }
  for(const [name,words,value] of [["website","rodo წერტილი ge","rodo.ge"],["email","info ძაღლუკა rodo წერტილი ge","info@rodo.ge"]] as const){
    const address=Object.assign(doc.createElement("input"),{name,inputMode:"text"})
    form.append(address)
    await focus(address)
    await click()
    await say(words)
    assert.equal(address.value,value)
  }
  const date=Object.assign(doc.createElement("input"),{type:"date",name:"start",min:"2026-12-01",max:"2028-05-01",value:"2027-01-01"})
  form.append(date)
  await focus(date)
  for(const invalid of ["29 თებერვალი 2027","2029-01-20","32 მარტი","დღეს"]){
    await click()
    await say(invalid)
    assert.equal(doc.querySelector(".ud-panel .ud-notice")!.textContent!.includes("ჩასმა"),false)
    assert.equal(date.value,"2027-01-01")
  }
  for(const [words,expected] of [["თხუთმეტი იანვარს","2027-01-15"],["14 მარტი 2027 წელი","2027-03-14"],["01.08.2027","2027-08-01"],["2028-02-29","2028-02-29"]] as const){
    const before=date.value
    await click()
    await say(words)
    assert.equal(date.value,before)
    assert.ok(doc.querySelector(".ud-panel .ud-notice")!.textContent!.includes(expected.split("-").reverse().join(".")))
    await click(".ud-panel .ud-notice button")
    assert.equal(date.value,expected)
  }
  const transient=doc.createElement("textarea")
  form.append(transient)
  await focus(transient)
  await click()
  await act(async()=>{transient.hidden=true})
  assert.ok(latest().aborted)
  await say("არ უნდა ჩაიწეროს")
  assert.equal(transient.value,"")
  assert.equal(doc.querySelector(".ud-mic"),null)
  const quantity=Object.assign(doc.createElement("input"),{type:"number",min:"1",max:"50",value:"10"})
  form.append(quantity)
  await focus(quantity)
  for(const words of ["-11","51","1e3","?", "23"]){
    await click()
    await say(words)
    assert.equal(quantity.value,"10")
    assert.equal(doc.querySelector(".ud-panel .ud-notice")!.textContent!.includes("ჩასმა"),words==="23",doc.querySelector(".ud-panel .ud-notice")!.textContent!)
  }
  await click(".ud-panel .ud-notice button")
  assert.equal(quantity.value,"23")
  await click()
  await act(async()=>{quantity.remove()})
  assert.ok(latest().aborted)
  await say("30")
  assert.equal(quantity.value,"23")
  assert.equal(submits,0)
})
