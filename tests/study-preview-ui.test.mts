import test, {type TestContext} from "node:test"
import assert from "node:assert/strict"
import {randomBytes} from "node:crypto"
import {JSDOM} from "jsdom"
import {act,createElement,StrictMode} from "react"
import {StudyForm} from "../src/app/research/controls"
import {validateStudy} from "../src/lib/brand/free-study"
import {studyIntake,revisePreview,validStudyPreview} from "../src/lib/brand/study-preview"

const about="ხელნაკეთ ჭიქებს ვამზადებთ კაფეებისთვის."
const mock={url:"https://clay.ge/",title:"Clay",description:about,heading:"სახელოსნო",icon:null,image:null,
  warning:"",token:"bound",name:"Clay",offer:about,audience:"კაფეები",questions:[]}
const failed=(issue="busy",status=409)=>Response.json({issue,message:"სცადე ხელახლა."},{status})

async function setup(t:TestContext,reply:(data:URLSearchParams)=>Response|Promise<Response>){
  const {window}=new JSDOM("<div id='root'></div>",{url:"https://app.unda.pro/research"})
  const doc=window.document
  const calls:URLSearchParams[]=[]
  const globals={window,document:doc,navigator:window.navigator,self:window,IS_REACT_ACT_ENVIRONMENT:true,
    requestAnimationFrame:()=>0,
    async fetch(url:string,init:RequestInit){
      assert.equal(url,"/research/action")
      assert.equal(init.method,"POST")
      assert.equal(new Headers(init.headers).get("Accept"),"application/json")
      assert.ok(init.body instanceof URLSearchParams)
      calls.push(init.body)
      return reply(init.body)
    }}
  const saved=Object.keys(globals).map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)] as const)
  for(const [key,value] of Object.entries(globals))Object.defineProperty(globalThis,key,{configurable:true,value})
  const {createRoot}=await import("react-dom/client")
  const root=createRoot(doc.getElementById("root")!)
  t.after(async()=>{
    await act(async()=>root.unmount())
    window.close()
    for(const [key,v] of saved)if(v)Object.defineProperty(globalThis,key,v);else Reflect.deleteProperty(globalThis,key)
  })
  const render=async(website:string)=>act(async()=>{
    root.render(createElement(StrictMode,null,createElement(StudyForm,{website,key:website})))
  })
  const settle=()=>act(async()=>{await new Promise(resolve=>setTimeout(resolve,18))})
  function button(selector="button[type=submit]"){
    const found=doc.querySelector<HTMLButtonElement>(selector)
    assert.ok(found,"Missing "+selector+" on "+doc.body.textContent)
    return found
  }
  const click=async(selector?:string)=>act(async()=>button(selector).click())
  async function fill(selector:string,value:string){
    const el=doc.querySelector<HTMLInputElement|HTMLTextAreaElement>(selector)
    assert.ok(el)
    const set=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),"value")!.set!
    await act(async()=>{
      set.call(el,value)
      el.dispatchEvent(new window.Event("input",{bubbles:true}))
    })
  }
  return {calls,render,settle,button,click,fill,doc,window}
}

test("prefilled website goes directly to free preview, a mismatch blocks start, retry keeps the same proof and answers",async t=>{
  const {calls,render,settle,button,click,doc}=await setup(t,data=>data.get("action")==="intake"?
    Response.json({...mock,warning:"გადაამოწმე მისამართი"}):failed())
  await render("clay.ge")
  await settle()
  assert.equal(calls.length,1)
  assert.deepEqual(Object.fromEntries(calls[0]!),{website:"clay.ge",action:"intake"})
  assert.match(doc.body.textContent??"",/ხელნაკეთ ჭიქებს/)
  assert.equal(doc.querySelector("textarea"),null)
  assert.ok(button().disabled)
  await click("input[type=checkbox]")
  assert.equal(button().disabled,false)
  await click()
  assert.deepEqual(Object.fromEntries(calls[1]!),{action:"start",website:"clay.ge",name:"Clay",notes:"",
    preview:"bound",confirm:"yes",websiteVerified:"yes"})
  assert.ok(doc.querySelector("[role=alert]"))
  await click()
  assert.deepEqual(calls[2],calls[1])
  await click(".cab-actions button[type=button]")
  assert.equal(doc.querySelector<HTMLInputElement>("input[inputmode=url]")?.value,"clay.ge")
})

test("intake → corrections → signature → start sends only founder corrections and answers and never starts on edits",async t=>{
  const old=process.env.BETTER_AUTH_SECRET
  process.env.BETTER_AUTH_SECRET=randomBytes(32).toString("hex")
  t.after(()=>{if(old===undefined)delete process.env.BETTER_AUTH_SECRET;else process.env.BETTER_AUTH_SECRET=old})
  let verified=false
  const {calls,render,settle,click,fill,doc,button}=await setup(t,data=>{
    const input=validateStudy({website:data.get("website")??"",name:data.get("name")??"",notes:data.get("notes")??""})!
    if(data.get("action")==="intake")return studyIntake("owner",input,async()=>({
      name:"Clay",offer:"ჭიქები",offerQuote:"ჭიქებს",audience:"კაფეები",audienceQuote:"კაფეებისთვის",
      questions:[{id:"delivery",evidence:"მიწოდება",alternative:""}]
    }),async()=>({title:mock.title,icon:null,image:null,site:{url:mock.url,name:"Clay",contact:false,topics:["მიწოდება"],description:about}}))
    const form=new FormData()
    data.forEach((value,key)=>form.set(key,value))
    if(data.get("action")==="preview")return revisePreview("owner",input,form)
    verified=validStudyPreview("owner",input,form)
    return failed()
  })
  await render("clay.ge")
  await settle()
  assert.equal(doc.querySelectorAll("textarea").length,1)
  assert.match(doc.body.textContent??"",/სად აწვდი შეკვეთებს/)
  await fill(".fs-question textarea","მცხეთა")
  await click(".fs-review button")
  await fill("input","River Design")
  await fill("textarea","ჯამები და თეფშები")
  await click()
  assert.equal(calls.length,1)
  assert.ok(button().disabled)
  await click("input[type=checkbox]")
  await click()
  assert.equal(calls.length,3)
  assert.equal(calls[1]!.get("action"),"preview")
  assert.equal(calls[2]?.get("action"),"start")
  assert.equal(calls[2]?.get("name"),"River Design")
  assert.equal(calls[2]?.get("notes"),"შეთავაზება — ჯამები და თეფშები\nბაზარი — მცხეთა")
  assert.ok(verified)
})

test("no website accepts the optional comparison alongside both questions without adding new requirements",async t=>{
  const {calls,render,settle,button,click,fill,doc}=await setup(t,data=>data.get("action")==="start"?failed():
    Response.json({...mock,url:"",token:"",questions:[{id:"offer",text:"რა პროდუქტს ამზადებ?",required:true},
      {id:"audience",text:"ვინ მოგმართა ბოლოს?",required:false}]}))
  await render("")
  await settle()
  assert.equal(calls.length,0)
  assert.equal(doc.querySelectorAll("input,textarea").length,1)
  await fill("input","https://www.linkedin.com/company/test")
  await click()
  await settle()
  assert.equal(calls.length,0)
  await click(".cab-actions button[type=button]")
  assert.equal(doc.querySelectorAll("input,textarea").length,2)
  assert.ok(doc.querySelector(".fs-voice"))
  await fill("input[name=name]","Clay")
  await fill("textarea","გვაქვს მცირე სახელოსნო.")
  await click()
  await settle()
  assert.deepEqual(Object.fromEntries(calls[0]!),{action:"intake",name:"Clay",notes:"გვაქვს მცირე სახელოსნო."})
  assert.equal(doc.querySelectorAll(".fs-question textarea").length,2)
  await fill("input[name=ownerComparisons]","ტან ტანი")
  assert.ok(button().disabled)
  await fill(".fs-question textarea[required]","ჭიქები")
  assert.equal(button().disabled,false)
  await click()
  assert.deepEqual(Object.fromEntries(calls[1]!),{action:"start",website:"",name:"Clay",confirm:"yes",noSite:"yes",ownerComparisons:"ტან ტანი",
    notes:"გვაქვს მცირე სახელოსნო.\nშეთავაზება — ჭიქები"})
  assert.equal(doc.querySelector<HTMLTextAreaElement>("textarea")?.value,"ჭიქები")
})

test("a failed website check can be retried or completed manually without a new-site offer flag",async t=>{
  const {calls,render,settle,click,fill,doc}=await setup(t,data=>data.get("website")?failed("website",422):
    data.get("action")==="start"?failed():Response.json({...mock,url:"",token:""}))
  await render("clay.ge")
  await settle()
  assert.ok(doc.querySelector("[role=alert]"))
  await click()
  await settle()
  assert.equal(calls.length,2)
  await click(".cab-actions button[type=button]")
  assert.match(doc.body.textContent??"",/clay.ge/)
  await fill("input[name=name]","Clay")
  await fill("textarea",about)
  await click()
  await settle()
  await click()
  assert.equal(calls[3]!.get("action"),"start")
  assert.equal(calls[3]!.get("noSite"),null)
  assert.equal(calls[3]!.get("website"),"")
})

test("manual Georgian dictation is editable, blocks submission while listening, and sends only reviewed text",async t=>{
  const {calls,render,settle,button,click,fill,doc,window}=await setup(t,()=>Response.json({...mock,url:"",token:""}))
  let finish=()=>{}
  class Recognition {
    lang=""
    onresult!:(e:unknown)=>void
    onend!:()=>void
    start(){
      assert.equal(this.lang,"ka-GE")
      finish=()=>{
        this.onresult({results:[[{transcript:about}]]})
        this.onend()
      }
    }
  }
  Object.defineProperty(window,"SpeechRecognition",{value:Recognition})
  await render("")
  await click(".cab-actions button[type=button]")
  await fill("input[name=name]","Clay")
  await click(".fs-voice button")
  assert.ok(button().disabled)
  await act(async()=>finish())
  assert.equal(doc.querySelector<HTMLTextAreaElement>("textarea")?.value,about)
  assert.equal(calls.length,0)
  await fill("textarea",about+" მცხეთაში.")
  await click()
  await settle()
  assert.deepEqual(Object.fromEntries(calls[0]!),{action:"intake",name:"Clay",notes:about+" მცხეთაში."})
})

test("only local destinations are followed on start and successful navigation remains locked",async t=>{
  let destination="https://example.com/cabinet"
  const {calls,render,settle,click,button,doc,window}=await setup(t,data=>
    Response.json(data.get("action")==="intake"?mock:{started:true,redirect:destination}))
  await render("clay.ge")
  await settle()
  await click()
  assert.ok(doc.querySelector("[role=alert]"))
  assert.equal(button().disabled,false)
  destination="/research#started"
  await click()
  assert.equal(window.location.hash,"#started")
  assert.ok(button().disabled)
  await click()
  assert.equal(calls.length,3)
})

test("expired review recovers the signed preview, awaits explicit re-confirmation and keeps answers",async t=>{
  const {calls,render,settle,click,fill,doc}=await setup(t,data=>{
    if(data.get("action")==="intake")return Response.json({...mock,questions:[{id:"priority",text:"რომელი მიმართულება?",required:false}]})
    if(data.get("action")==="preview")return data.has("intakeToken")?failed("confirm"):
      Response.json({...mock,description:"განახლებული გვერდი",token:"renewed"})
    return failed()
  })
  await render("clay.ge")
  await settle()
  await fill("textarea","კაფეები")
  await click()
  assert.deepEqual(calls.map(c=>c.get("action")),["intake","preview","preview"])
  assert.match(doc.body.textContent??"",/განახლებული გვერდი/)
  assert.equal(doc.querySelector<HTMLTextAreaElement>("textarea")?.value,"კაფეები")
  await click()
  assert.equal(calls[3]!.get("preview"),"renewed")
})

test("late responses do not replace input and repeated submission does not launch two studies",async t=>{
  let release:(r:Response)=>void=()=>{}
  const {calls,render,settle,click,fill,doc}=await setup(t,data=>{
    if(data.get("website")==="clay.ge"&&data.get("action")==="intake")return Response.json(mock)
    return new Promise<Response>(resolve=>{release=resolve})
  })
  await render("former.ge")
  await settle()
  await click(".cab-actions button")
  await fill("input","clay.ge")
  await act(async()=>release(Response.json({...mock,name:"Former"})))
  assert.equal(doc.querySelector(".fs-review"),null)
  await click()
  await settle()
  const form=doc.querySelector(".fs-intake")!
  assert.equal(form.querySelector("button[type=submit]"),null)
  await act(async()=>{
    for(let i=0;i<2;i++)form.dispatchEvent(new doc.defaultView!.Event("submit",{bubbles:true,cancelable:true}))
  })
  assert.equal(calls.filter(c=>c.get("action")==="start").length,1)
  await act(async()=>release(failed()))
})

test("owner comparisons are optional, submitted separately, and rebound when changed or cleared",async t=>{
  const {calls,render,settle,fill,click,button,doc}=await setup(t,data=>{
    if(data.get("action")==="intake")return Response.json(mock)
    if(data.get("action")==="preview")return Response.json({token:"revised",warning:""})
    return failed()
  })
  await render("clay.ge")
  await settle()
  const selector="input[name=ownerComparisons]"
  const input=doc.querySelector<HTMLInputElement>(selector)!
  assert.equal(input.required,false)
  assert.equal(input.maxLength,500)
  assert.match(input.labels![0]!.textContent!,/ვის გადარებენ მყიდველები[?].*არასავალდებულო.*სახელი ან ბმული/)
  assert.equal(button().disabled,false)
  await fill(selector,"  ")
  await click()
  assert.equal(calls[1]!.get("action"),"start")
  assert.equal(calls[1]!.has("ownerComparisons"),false)
  const hint='ტან ტანი "<img src=x>" https://example.ge/?q=a+b&name=other'
  await fill(selector," "+hint+" ")
  await click()
  assert.equal(calls[2]!.get("action"),"preview")
  assert.equal(calls[3]!.get("preview"),"revised")
  for(const request of calls.slice(2)){
    assert.equal(request.get("ownerComparisons"),hint)
    assert.deepEqual(request.getAll("name"),["Clay"])
    assert.equal(request.get("notes"),"")
  }
  assert.equal(doc.querySelector('img[src="x"]'),null)
  await fill(selector,"")
  await click()
  assert.equal(calls[4]!.get("action"),"preview")
  assert.equal(calls[5]!.has("ownerComparisons"),false)
})


test("intentional website submission starts once with signed proof and no extra review screen",async t=>{
  const {calls,render,settle,click,fill,doc,window}=await setup(t,data=>
    Response.json(data.get("action")==="intake"?{...mock,questions:[],warning:""}:{started:true,redirect:"/research#ready"}))
  await render("")
  await fill("input","clay.ge")
  await click()
  await settle()
  assert.deepEqual(calls.map(c=>c.get("action")),["intake","start"])
  assert.equal(calls[1]?.get("preview"),"bound")
  assert.equal(doc.querySelector(".fs-review"),null)
  assert.equal(window.location.hash,"#ready")
})
