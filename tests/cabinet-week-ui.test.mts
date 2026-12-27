import assert from "node:assert/strict"
import test from "node:test"
import {act,createElement} from "react"
import {createRoot} from "react-dom/client"
import {JSDOM} from "jsdom"
import {WeekBoard} from "../src/app/cabinet/week"
import {recommend, type WeekScreen} from "../src/lib/brand/week"
import {shift} from "../src/application/analytics/brand-overview"
import {propose,type Frame,type StrategyScreen} from "../src/lib/brand/strategy"
import {weekDecisionFixture} from "./week-editorial-fixture"

test("weekly goal, calendar, reasons, draft editor, history and truthful totals",async t=>{
  const {window}=new JSDOM("<!doctype html><div id='root'></div>",{url:"https://app.unda.pro/cabinet"})
  const doc=window.document
  const frame:Frame={status:"ready",channels:["facebook"],byChannel:[],
    weeks:Array.from({length:8},(_,i)=>({date:shift("2026-12-13",(i-7)*7),posts:i,views:i===0?null:i-1,engagement:i*2}))}
  const plan=propose("სატესტო",{host:"",site:null,observed:"",status:"absent",saved:false,
    accounts:[],answers:{topic:null,voice:null},history:[]},frame,"awareness")
  const state:StrategyScreen={frame,draft:plan,current:null,archive:[],previous:[],version:"f".repeat(64),warning:""}
  const start="2026-12-14"
  const outline=recommend(state,start,start,"სატესტო")
  const week:WeekScreen={start,today:start,thisWeek:start,version:state.version,plan:outline,proposal:outline,changes:[],available:["facebook"],
    notes:"",prior:[],conclusion:"",measurement:null,assessment:"",legacy:false,otherStrategy:false,pendingChange:false}
  const calls:string[]=[]
  const globals={window,document:doc,navigator:window.navigator,IS_REACT_ACT_ENVIRONMENT:true,self:window,
    FormData:window.FormData,fetch:async(path:string,{body}:{body:FormData})=>{
      assert.equal(path,"/cabinet/brand")
      assert.equal(body.get("id"),"brand")
      const action=String(body.get("action"))
      calls.push(action)
      assert.equal(body.get("week"),week.start)
      return Response.json(week)
    }}
  const originals=Object.keys(globals).map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)] as const)
  for(const [key,value] of Object.entries(globals))Object.defineProperty(globalThis,key,{configurable:true,value})
  const root=createRoot(doc.getElementById("root")!)
  t.after(async()=>{
    await act(async()=>root.unmount());window.close()
    for(const [key,d] of originals)if(d)Object.defineProperty(globalThis,key,d);else Reflect.deleteProperty(globalThis,key)
  })
  const press=async(selector:string)=>act(async()=>doc.querySelector<HTMLButtonElement>(selector)!.click())
  const render=()=>act(async()=>root.render(createElement(WeekBoard,{key:week.start,start:week.start,name:"სატესტო",brandId:"brand",note:"note"})))
  await render()
  assert.equal(doc.querySelectorAll(".wk-days button").length,7)
  assert.match(doc.querySelector(".wk-intro")!.textContent,/დაამტკიცე სტრატეგია/)
  assert.ok(doc.querySelector(".wk-event")!.textContent.includes(outline.items[0]!.why))
  assert.equal(doc.querySelector(".wk-event a")!.getAttribute("href"),"/cabinet?tab=content&week="+start+"&item=0&revision="+week.version.slice(0,16))
  await press(".wk-days button:last-child")
  assert.equal(doc.querySelectorAll(".wk-event").length,0)
  await press(".wk-days button:last-child")
  await press(".wk-actions .wk-btn")
  assert.equal(doc.querySelectorAll("fieldset .wk-sub").length,1)
  await press("fieldset .wk-sub button")
  assert.match(doc.querySelector("fieldset")!.textContent,/0 პუბლიკაცია/)
  await press("fieldset .wk-actions .wk-link")
  assert.equal(doc.querySelectorAll(".wk-event").length,1)
  assert.deepEqual(calls,["weekly.read"])
  const [first]=outline.items
  outline.items=Array.from({length:100},(_,i)=>({...first!,title:"თემა "+(i+1)}))
  await act(async()=>root.render(createElement(WeekBoard,{key:"many",start,name:"სატესტო",brandId:"brand"})))
  const last=doc.querySelectorAll(".wk-event a")[99]!
  assert.ok(last.getAttribute("href")!.includes("&item=99&"))
  await press(".wk-actions .wk-btn")
  await press("fieldset .wk-line .wk-btn")
  assert.equal(doc.querySelectorAll("fieldset .wk-sub").length,101)
  assert.equal(doc.querySelector<HTMLButtonElement>("fieldset .cab-button")!.disabled,false)
  await act(async()=>root.render(createElement(WeekBoard,{key:"last",start,name:"სატესტო",brandId:"brand",item:99,revision:week.version.slice(0,16)})))
  assert.equal(doc.querySelector("#unda-week h3")!.textContent,"თემა 100")
  week.editorial={...weekDecisionFixture(),
    commercial:{channel:"facebook",offerOrReason:"სკამის აღდგენა",nextStepOrReview:"ფოტო გამოგვიგზავნეთ."},
    promotion:{channel:"facebook",budgetGel:30,rationale:"ადგილობრივი მყიდველები",timingAndReview:"პირველი დღე"}}
  week.legacy=true
  await act(async()=>root.render(createElement(WeekBoard,{key:"legacy",start,name:"სატესტო",brandId:"brand"})))
  const summary=doc.querySelector(".wk-editorial")!.textContent
  for(const word of ["სკამის აღდგენა","ფოტო გამოგვიგზავნეთ.","Facebook","30 ₾","ცალკე თანხმობა"])
    assert(summary.includes(word))
  delete week.editorial
  week.start="2026-12-07";week.plan=null;week.proposal=null
  week.measurement={date:"2026-12-13",posts:0,views:null,engagement:13}
  await render()
  assert.deepEqual([...doc.querySelectorAll(".wk-cols strong")].map(n=>n.textContent),["0","—","13"])
  assert.equal(doc.querySelector("form"),null)
})
