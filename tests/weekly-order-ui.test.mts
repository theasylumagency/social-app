import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { JSDOM } from "jsdom"
import { ResearchStudio } from "../src/app/cabinet/research-studio"
import type { StudioSnapshot } from "../src/lib/brand/studio-model"
import type { OrderView } from "../src/lib/brand/production-order"

test("the weekly quote replaces both approval paths, keeps the editor and never reorders on a read",async t=>{
  const {window:w}=new JSDOM("<div id='root'></div>",{url:"https://app.unda.pro/cabinet?tab=week"})
  const doc=w.document
  const calls:FormData[]=[]
  const timers=new Set<()=>void>()
  const native=setTimeout, cancel=clearTimeout
  let conflict=false
  const order:OrderView={
    state:"quote",count:2,quoted:"a".repeat(64),total:23,balance:800,reused:1,units:4,finished:0,spent:0,media:[],blocked:[],
    lines:[{label:"რილსი · 10 წმ",count:1,credits:20},{label:"ვიდეოს საწყისი კადრი",count:1,credits:1},{label:"კარუსელის ბარათი",count:2,credits:2}],
    moves:[{postKey:"p2",title:"სათაური",from:"2026-12-29",to:"2027-01-02",reason:"თარიღი გასულია."}],
  }
  const texts={total:2,approved:2,available:0,waiting:0,approvedKeys:["p1","p2"],availableKeys:[] as string[]}
  const view:StudioSnapshot={
    token:"one",week:"2026-12-28",undo:"copy",
    study:{id:"s",revision:1,status:"confirmed",summary:"",questions:[],prices:0,goals:[],error:null},
    strategy:{id:"d",revision:1,status:"approved",objective:"",rationale:"",error:null},
    plan:{id:"w",version:1,status:"ready",objective:"",directions:[],error:null},
    editor:{stage:"copy",turns:[],requests:[],internalCount:2,writable:true,texts,order},
    posts:{status:"ready",tasks:[],notes:[],error:null,items:[
      {title:"სათაური",date:"2026-12-31",postKey:"p1",format:"carousel",channel:"instagram",copy:"პირველი",visual:""},
      {title:"სათაური",date:"2026-12-29",postKey:"p2",format:"reel",channel:"facebook",copy:"მეორე",visual:""},
    ]},
  }
  const globals={
    window:w,self:w,document:doc,navigator:w.navigator,FormData:w.FormData,IS_REACT_ACT_ENVIRONMENT:true,
    setTimeout(fn:()=>void,ms:number,...args:unknown[]){
      if(ms!==8000)return native(fn,ms,...args)
      timers.add(fn);return fn
    },
    clearTimeout(handle:ReturnType<typeof native>|(()=>void)){
      if(typeof handle==="function")timers.delete(handle)
      else cancel(handle)
    },
    async fetch(url:string,{body}:{body:FormData}){
      assert.equal(url,"/cabinet/brand")
      calls.push(body)
      return conflict ? Response.json({message:"შეთავაზება შეიცვალა."},{status:409}) : Response.json(view)
    },
  }
  const old=Object.keys(globals).map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)] as const)
  for(const [k,v] of Object.entries(globals))Object.defineProperty(globalThis,k,{value:v,configurable:true})
  const root=createRoot(doc.getElementById("root")!)
  t.after(async()=>{
    await act(async()=>root.unmount())
    w.close()
    for(const [k,v] of old)if(v)Object.defineProperty(globalThis,k,v);else Reflect.deleteProperty(globalThis,k)
  })
  const click=(selector:string,n=1)=>act(async()=>{
    const button=doc.querySelector<HTMLElement>(selector)
    assert.ok(button,selector)
    for(let i=0;i<n;i++)button.click()
  })
  const refresh=()=>click(".rs-toolbar .cab-tool")
  const primary='.wo-order button[type="submit"]'
  const reopen=".wo-legacy button"
  await act(async()=>root.render(createElement(ResearchStudio,{brandId:"brand",tab:"week",enabled:true,inline:true})))
  await act(async()=>{await new Promise(r=>native(r,50))})
  assert.match(doc.querySelector(".wo-order")!.textContent,/29 დეკემბერი.*02 იანვარი.*თარიღი გასულია/)
  assert.match(doc.querySelector(".wo-balance")!.textContent,/800 კრედიტი.*777 კრედიტი/)
  assert.match(doc.querySelector(".wo-order")!.textContent,/გენერირებული წამი 2 კრედიტი ღირს.*საწყისი კადრი ცალკე ფასდება/)
  assert.equal(doc.querySelector(reopen)?.textContent,"მონახაზებთან დაბრუნება")
  assert.equal(doc.querySelector(".rs-session > form,.we-signoff"),null)
  assert.doesNotMatch(doc.body.textContent!,/ერთი ნაბიჯით უკან/)
  await click(".wo-link")
  assert.equal(doc.activeElement,doc.querySelector(".wo-order"))
  view.token="two"
  Object.assign(texts,{available:2,approved:0,availableKeys:["p1","p2"],approvedKeys:[]})
  await click(reopen)
  assert.deepEqual([...calls.at(-1)!.entries()].sort(),[["action","studio.reopen"],["expected","one"],["id","brand"]])
  assert.equal(doc.querySelector(reopen),null)
  assert.equal(doc.querySelectorAll(".op-written").length,2)
  assert.equal(doc.querySelector(primary)?.textContent,"შევქმნათ 2 პოსტი · 23 კრედიტი")
  assert.equal(calls.length,2)
  assert.equal(timers.size,0)
  // Both the legacy full approval and partial text consent must stay hidden
  // when generation is blocked or a quote becomes stale.
  order.blocked=["საჭიროა ბრენდის ფოტო."]
  view.editor!.internalCount=0
  await refresh()
  assert.match(doc.querySelector(".wo-blocked")!.textContent,/ბრენდის ფოტო/)
  assert.equal(doc.querySelector("form button[type=submit]"),null)
  order.blocked=[]
  order.balance=21
  await refresh()
  assert.equal(doc.querySelector("form button[type=submit]"),null)
  assert.match(doc.querySelector(".wo-balance")!.textContent,/გაკლია2 კრედიტი/)
  order.balance=800
  await refresh()
  conflict=true
  await click(primary)
  assert.match(doc.querySelector('.wo-order [role="alert"]')!.textContent,/შეთავაზება შეიცვალა/)
  assert.ok(doc.querySelector(primary+"[disabled]"))
  view.token="three";order.quoted="b".repeat(64)
  conflict=false
  await click('.wo-order [role="alert"] button')
  assert.equal(calls.at(-1)!.get("action"),"studio.read")
  const prior=calls.length
  order.state="working";view.token="four"
  await click(primary,2)
  assert.equal(calls.length,prior+1)
  assert.deepEqual([...calls.at(-1)!.entries()].sort(),[
    ["action","studio.produce"],["approved","yes"],["expected","three"],["id","brand"],["quoted","b".repeat(64)],
  ])
  assert.equal(doc.querySelector(primary),null)
  assert.equal(doc.querySelector(reopen),null)
  assert.equal(timers.size,1)
  assert.match(doc.querySelector(".wo-progress")!.textContent,/პოსტები მზადდება/)
  assert.match(doc.querySelector(".wo-progress")!.textContent,/2 პოსტისთვის 4 მასალას ვამზადებთ.*რიგშია/)
  assert.match(doc.querySelector(".wo-link")!.textContent,/მასალები · 0 \/ 4/)
  order.activity="images"
  await refresh()
  assert.match(doc.querySelector(".wo-progress")!.textContent,/სურათებზე ვმუშაობთ/)
  order.activity="movie"
  await refresh()
  assert.match(doc.querySelector(".wo-progress")!.textContent,/ვიდეოზე ვმუშაობთ/)
  assert.deepEqual(Array.from(doc.querySelectorAll(".op-calendar time"),node=>node.getAttribute("datetime")),["2026-12-31","2027-01-02"])
  order.state="partial";order.finished=4;order.spent=22
  order.media=[
    {postKey:"p2",kind:"video",slot:0,url:"/cabinet/brand?orderMovie=movie"},
    {postKey:"p1",kind:"image",slot:1,url:"/cabinet/brand?visual=asset&id=b"},
    {postKey:"p1",kind:"image",slot:0,url:"/cabinet/brand?orderAsset=a"},
    {postKey:"p1",kind:"image",slot:2,url:"https://example.org/other"},
  ]
  await act(async()=>{for(const fn of [...timers]){timers.delete(fn);fn()}})
  assert.equal(timers.size,0)
  assert.match(doc.querySelector(".wo-progress")!.textContent,/ნაწილობრივ.*22 კრედიტი/)
  assert.deepEqual(Array.from(doc.querySelectorAll(".op-day:first-child .wo-media img"),node=>node.getAttribute("src")),
    ["/cabinet/brand?orderAsset=a","/cabinet/brand?visual=asset&id=b"])
  assert.ok(doc.querySelector(".op-day:nth-child(2) video[controls]"))
  assert.equal(doc.querySelector("video[autoplay]"),null)
  order.state="done";order.spent=23
  await refresh()
  assert.match(doc.querySelector(".wo-progress")!.textContent,/პოსტები მზადაა.*23 კრედიტი/)
  await click(".wo-chat")
  assert.equal(doc.querySelector(".we-head .rs-talk-toggle")?.getAttribute("aria-expanded"),"true")
  assert.ok(calls.slice(prior+1).every(c=>c.get("action")==="studio.read"))
  const comment=doc.querySelector<HTMLTextAreaElement>(".we-head textarea[name=comment]")!
  await act(async()=>{
    comment.value="რომელი კადრი აირჩიეთ?"
    comment.dispatchEvent(new w.Event("input",{bubbles:true}))
  })
  await click(".we-head button[type=submit]")
  assert.equal(calls.at(-1)?.get("action"),"studio.editor")
  assert.equal(calls.at(-1)?.get("comment"),"რომელი კადრი აირჩიეთ?")
  assert.ok(!calls.some(c=>["studio.approve","studio.editor-texts","studio.undo"].includes(String(c.get("action")))))
  assert.equal(doc.querySelector("[data-replan]"),null)
  view.canReplan=true
  view.token="completed"
  await refresh()
  const beforeReplan=calls.length
  await click("[data-replan] summary")
  assert.equal(calls.length,beforeReplan)
  assert.match(doc.querySelector("[data-replan]")!.textContent,/2 პოსტი.*23 კრედიტი.*დამატებით კრედიტებს არ ჩამოგაჭრის/)
  view.token="second"
  delete view.canReplan
  delete view.editor
  view.plan={...view.plan!,id:"new",version:2,objective:"მყიდველმა იცოდეს, როგორ დასვას მისთვის მნიშვნელოვანი კითხვა."}
  view.posts=null
  view.undo="plan"
  view.previousOrder={version:1,state:"done",spent:23,total:23,lines:order.lines,posts:[
    {date:"2026-12-31",title:"ძველი ამბავი",media:order.media.filter(m=>m.postKey==="p1"),
      variants:[{channel:"instagram",caption:"დამტკიცებული ტექსტი",frames:[],script:"",onScreenText:[]}]},
    {date:"2027-01-02",title:"მეორე ამბავი",media:order.media.filter(m=>m.postKey==="p2"),
      variants:[{channel:"facebook",caption:"მეორე ტექსტი",frames:[],script:"",onScreenText:[]}]},
  ]}
  await click("[data-replan] button",2)
  assert.equal(calls.length,beforeReplan+1)
  assert.deepEqual([...calls.at(-1)!.entries()].sort(),[["action","studio.replan"],["expected","completed"],["id","brand"]])
  assert.equal(doc.querySelector("[data-replan]"),null)
  assert.match(doc.querySelector('[data-phase="plan"]')!.textContent,/ვერსია 2.*მყიდველმა/)
  assert.equal(doc.querySelector('.rs-session > form button[type="submit"]')?.textContent,"პოსტების ჩანაფიქრების მომზადება")
  await click("[data-previous-order] > summary")
  const archive=doc.querySelector("[data-previous-order]")!
  assert.match(archive.textContent!,/ვერსია 1.*2 პოსტი.*23 კრედიტი.*დამტკიცებული ტექსტი.*მეორე ტექსტი/)
  assert.equal(archive.querySelectorAll("img").length,2)
  assert.equal(archive.querySelectorAll("video[controls]").length,1)
  assert.equal(archive.querySelector("button,form,video[autoplay]"),null)
  assert.equal(calls.length,beforeReplan+1)
})
