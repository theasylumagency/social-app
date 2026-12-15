import assert from "node:assert/strict"
import test from "node:test"
import {act,createElement} from "react"
import {JSDOM} from "jsdom"
import {WeekBoard} from "../src/app/cabinet/week"
import {recommend, type WeekScreen} from "../src/lib/brand/week"
import {shift} from "../src/application/analytics/brand-overview"
import {propose,type Frame,type StrategyScreen} from "../src/lib/brand/strategy"

test("inline discussion keeps the chosen post and waits for explicit transcript sharing",async t=>{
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
  week.discussion={targets:["post-"+"a".repeat(24)],entries:[]}
  const input:{dictation?:Mic}={}
  class Mic{
    lang="";onresult!:(event:unknown)=>void;onend!:()=>void
    start(){input.dictation=this}
    abort(){}
  }
  Object.defineProperty(window,"webkitSpeechRecognition",{value:Mic})
  const calls:string[]=[]
  const globals={window,document:doc,navigator:window.navigator,IS_REACT_ACT_ENVIRONMENT:true,self:window,
    FormData:window.FormData,fetch:async(path:string,{body}:{body:FormData})=>{
      assert.equal(path,"/cabinet/brand")
      assert.equal(body.get("id"),"brand")
      const action=String(body.get("action"))
      calls.push(action)
      assert.equal(body.get("week"),week.start)
      if(action==="weekly.discuss"){
        assert.equal(body.get("text"),"რატომ ახლა?")
        assert.equal(body.get("target"),week.discussion!.targets[0])
        week.discussion!.entries.push({id:String(body.get("key")),target:week.discussion!.targets[0]!,date:start,version:week.version,
          outcome:"answered",options:[],subject:"თემა",text:"რატომ ახლა?",reply:"პირველი თავი იხსნება."})
      }
      return Response.json(week)
    }}
  const originals=Object.keys(globals).map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)] as const)
  for(const [key,value] of Object.entries(globals))Object.defineProperty(globalThis,key,{configurable:true,value})
  const {createRoot}=await import("react-dom/client")
  const root=createRoot(doc.getElementById("root")!)
  t.after(async()=>{
    await act(async()=>root.unmount());window.close()
    for(const [key,d] of originals)if(d)Object.defineProperty(globalThis,key,d);else Reflect.deleteProperty(globalThis,key)
  })
  const press=async(selector:string)=>act(async()=>doc.querySelector<HTMLButtonElement>(selector)!.click())
  const render=()=>act(async()=>root.render(createElement(WeekBoard,{key:week.start,start:week.start,name:"სატესტო",brandId:"brand",note:"note"})))
  await render()
  assert.equal(doc.querySelectorAll(".dc-open").length,2)
  await press(".dc-placement .dc-open")
  await press(".dc-placement .dc-voice")
  assert.equal(input.dictation?.lang,"ka-GE")
  await act(async()=>{input.dictation!.onresult({results:[[{transcript:"რატომ ახლა?"}]]});input.dictation!.onend()})
  assert.equal(doc.querySelector<HTMLTextAreaElement>(".dc textarea")!.value,"რატომ ახლა?")
  assert.deepEqual(calls,["weekly.read"])
  await press(".dc-placement button[type=submit]")
  assert.deepEqual(calls,["weekly.read","weekly.discuss"])
  assert.match(doc.querySelector(".dc-placement .dc-reply")!.textContent,/პირველი თავი/)
  assert.ok(doc.querySelector(".dc-history"))
})
