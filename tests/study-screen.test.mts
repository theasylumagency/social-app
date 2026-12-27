import {test} from "node:test"
import assert from "node:assert/strict"
import {JSDOM} from "jsdom"
import {act,createElement} from "react"
import {renderToStaticMarkup} from "react-dom/server"
import {FreeOverview,StudyView} from "../src/app/research/study-view"
import {StudyForm,Invite} from "../src/app/research/controls"
import {initialStudy} from "../src/lib/brand/initial-study"
import type {FreeStudy} from "../src/lib/brand/free-study"

const now=new Date("2026-12-19T20:21:13Z")
const input={name:"River Design",website:"",notes:"ვქმნით მცირე ზომის ავეჯს ოჯახებისთვის."}
const result=initialStudy(input,null,now)
const study:FreeStudy={...input,brandId:"only-for-test",createdAt:now.toISOString(),retryAt:null,durationMs:1,error:"",status:"ready",result}

test("fresh accounts bypass the old gate and a completed study links to its sections",()=>{
  const before=renderToStaticMarkup(createElement(FreeOverview,{study:null,eligible:true}))
  assert.equal(before,"")
  assert.doesNotMatch(before,/აირჩიე ტარიფი|გაუზიარე მეგობარს/)
  const ready=renderToStaticMarkup(createElement(FreeOverview,{study,eligible:false}))
  assert.match(ready,/River Design/)
  assert.match(ready,/cabinet\?tab=week/)
  assert.doesNotMatch(ready,/დაიწყე უფასო კვლევა|გაუზიარე მეგობარს/)
})
test("a completed free study is the only place with an invitation; no posts or paid promotions leak",()=>{
  for(const paid of [true,false]){
    const view=JSDOM.fragment(renderToStaticMarkup(createElement(StudyView,{study,paid,invite:true})))
    assert.equal(view.querySelectorAll(".fs-invite").length,paid?0:1)
    assert.equal(view.querySelectorAll(".fs-item").length,result.week.items.length)
    assert.equal(view.querySelectorAll("form").length,0)
    assert.equal(view.textContent.includes("პირველი კვირის პოსტების მომზადება"),!paid)
    assert.ok(view.querySelector("#week")&&view.querySelector("#strategy"))
  }
  const failed=renderToStaticMarkup(createElement(StudyView,{study:{...study,result:null,status:"failed",error:"technical"},invite:true}))
  assert.match(failed,/კვლევის გაგრძელება/)
  assert.doesNotMatch(failed,/გაუზიარე მეგობარს|name="website"/)
})
test("a carried website is checked without starting a study; an empty form asks for a website first",()=>{
  const view=JSDOM.fragment(renderToStaticMarkup(createElement(StudyForm,{website:"www.unda.pro"})))
  assert.equal(view.querySelector("input[name=website]")?.getAttribute("value"),"www.unda.pro")
  assert.match(view.textContent,/ვკითხულობთ ვებსაიტს/)
  assert.equal(view.querySelector("input[name=confirm],button[type=submit]"),null)
  const empty=JSDOM.fragment(renderToStaticMarkup(createElement(StudyForm,{website:""})))
  assert.ok(empty.querySelector("input[name=website][required]"))
  assert.equal(empty.querySelector("textarea,input[name=name]"),null)
  assert.match(empty.textContent,/ვებსაიტი არ მაქვს/)
  assert.equal(empty.querySelector("input[name=confirm]"),null)
})
test("clipboard and events are independent of the private research URL and content",async t=>{
  const {window}=new JSDOM("<div id='root'></div>",{url:"https://app.unda.pro/research?website=secret.example&view=record"})
  const document=window.document
  const events:string[]=[],written:string[]=[]
  Object.defineProperty(window.navigator,"clipboard",{value:{writeText:async(url:string)=>{written.push(url)}}})
  const globals={window,document,navigator:window.navigator,self:window,IS_REACT_ACT_ENVIRONMENT:true,
    fetch:async (url:string,init:RequestInit)=>{events.push(url+"?"+String(init.body));return new Response(null,{status:204})}}
  const old=Object.keys(globals).map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)] as const)
  for(const [k,value] of Object.entries(globals))Object.defineProperty(globalThis,k,{configurable:true,value})
  const {createRoot}=await import("react-dom/client")
  const root=createRoot(document.getElementById("root")!)
  t.after(async()=>{
    await act(async()=>root.unmount());window.close()
    for(const [key,descriptor] of old)if(descriptor)Object.defineProperty(globalThis,key,descriptor);else Reflect.deleteProperty(globalThis,key)
  })
  await act(async()=>root.render(createElement(Invite)))
  assert.deepEqual(events,[])
  await act(async()=>document.querySelector("button")!.click())
  assert.deepEqual(written,["https://app.unda.pro/research/action?via=friend"])
  assert.deepEqual(events,["/research/action?action=invite&kind=click","/research/action?action=invite&kind=copy"])
})

test("free sections show just the selected work, with the plan link after the week only",()=>{
  for(const section of ["brand","strategy","week"] as const){
    const view=JSDOM.fragment(renderToStaticMarkup(createElement(StudyView,{study,section,invite:true})))
    for(const id of ["brand","strategy","week"])assert.equal(!!view.querySelector("#"+id),section===id)
    assert.equal(!!view.querySelector(".fs-proposal"),section==="week")
    assert.equal(!!view.querySelector('a[href="/research"]'),section==="brand")
    assert.equal(view.querySelector(".fs-invite"),null)
    assert.ok(view.textContent?.includes(section==="brand"?result.summary:section==="strategy"?result.plan.objective:result.week.focus))
  }
})

test("a region answer alone never hides the chance to add a description after a failed crawl",()=>{
  const notes="ბაზარი — მცხეთა"
  const failed=JSDOM.fragment(renderToStaticMarkup(createElement(FreeOverview,{study:{...study,website:"https://river.ge/",notes,result:null,status:"failed",error:"unavailable"},eligible:false})))
  assert.equal(failed.querySelector('textarea[name="notes"]')?.getAttribute("maxlength"),String(1399-notes.length))
})

test("a short report shows a source conflict and two prices with scope without inventing missing terms",async()=>{
  const {sample}=await import("./short-study-fixture")
  const contrast="უცნობია, 1–2 პოსტი ორივე გვერდს ერთად ეხება თუ თითოეულს."
  const updated:FreeStudy={...study,name:"UNDA",result:{...result,engine:"short",short:{
    conflicts:[{url:"https://shop.example/product/00680",title:"MQ177-4",excerpts:["გარანტია 3 წელი","გარანტია 12 თვე"]}],
    buyers:[{name:"კლიენტი",moment:"ეძებს სააგენტოს.",question:"რას მივიღებ?",alternatives:["Mini"],hesitation:"ფასი.",answer:"ნახე პაკეტი.",
      offers:["Single"],prices:[{name:"Single თვეში",amount:"349",currency:"GEL",kind:"listed"}]}],
    competitors:[{name:"DoSocial",url:"https://dosocial.ge/pricing/",price:"350 ₾ თვეში",offer:"Mini · ორი გვერდი",contrast}],
    difference:"მოცულობა განსხვავდება.",post:sample.post,ideas:[],horizon:"",pages:[],channels:[],searchedAt:now.toISOString()
  }}}
  const view=JSDOM.fragment(renderToStaticMarkup(createElement(StudyView,{study:updated,section:"brand"})))
  const prices=view.querySelector("#market")!.textContent!
  assert.match(prices,/Single თვეში · 349 ₾.*350 ₾ თვეში.*ორი გვერდი/)
  assert.ok(prices.includes(contrast))
  assert.match(view.querySelector("#brand")!.textContent!,/3 წელი.*12 თვე/)
  assert.ok(view.querySelector('#brand a[href="https://shop.example/product/00680"]'))
})
