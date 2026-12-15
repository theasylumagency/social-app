import assert from "node:assert/strict"
import test from "node:test"
import {act,createElement} from "react"
import {createRoot} from "react-dom/client"
import {JSDOM} from "jsdom"
import {Strategy} from "../src/app/cabinet/strategy"
import {shift} from "../src/application/analytics/brand-overview"
import {propose,type Frame,type StrategyScreen} from "../src/lib/brand/strategy"

test("strategy shows history before approval, distinguishes gaps from zero, and confirms only on an explicit action",async t=>{
  const {window}=new JSDOM("<!doctype html><div id='root'></div>",{url:"https://app.unda.pro/cabinet"})
  const doc=window.document
  const frame:Frame={status:"ready",channels:["facebook"],byChannel:[],
    weeks:Array.from({length:8},(_,i)=>({date:shift("2026-12-13",(i-7)*7),posts:i,views:i===0?null:i-1,engagement:i*2}))}
  const plan=propose("სატესტო",{host:"",site:null,observed:"",status:"absent",saved:false,
    accounts:[],answers:{topic:null,voice:null},history:[]},frame,"awareness")
  const state:StrategyScreen={frame,draft:plan,current:null,archive:[],previous:[],version:"f".repeat(64),warning:""}
  const calls:string[]=[]
  const globals={window,document:doc,navigator:window.navigator,IS_REACT_ACT_ENVIRONMENT:true,self:window,
    FormData:window.FormData,fetch:async(path:string,{body}:{body:FormData})=>{
      assert.equal(path,"/cabinet/brand")
      assert.equal(body.get("id"),"brand")
      const action=String(body.get("action"))
      calls.push(action)
      if(action==="strategy.approve"){
        assert.equal(body.get("version"),state.version)
        state.current={kind:"approved",id:"1",date:"2026-12-14",plan,frame,assessment:null,reason:plan.rationale}
        state.archive=[state.current];state.draft=null
      }
      return Response.json(state)
    }}
  const originals=Object.keys(globals).map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)] as const)
  for(const [key,value] of Object.entries(globals))Object.defineProperty(globalThis,key,{configurable:true,value})
  const root=createRoot(doc.getElementById("root")!)
  t.after(async()=>{
    await act(async()=>root.unmount());window.close()
    for(const [key,d] of originals)if(d)Object.defineProperty(globalThis,key,d);else Reflect.deleteProperty(globalThis,key)
  })
  const press=async(selector:string)=>act(async()=>doc.querySelector<HTMLButtonElement>(selector)!.click())
  await act(async()=>root.render(createElement(Strategy,{brandId:"brand",name:"სატესტო"})))
  assert.equal(doc.querySelectorAll(".st-bars button").length,8)
  assert.equal(doc.querySelectorAll("[data-state=zero]").length,1)
  assert.equal(doc.querySelectorAll("[data-state=gap]").length,1)
  assert.equal(doc.querySelector(".st-ledger"),null)
  await press(".st-tabs button:last-child")
  await press(".st-bars button:nth-of-type(4)")
  assert.match(doc.querySelector(".st-reading")!.textContent,/პოსტები 3/)
  await press(".st-actions .st-button")
  assert.ok(doc.querySelector("textarea"))
  await press("form .st-link")
  assert.deepEqual(calls,["strategy.read"])
  await press(".st-actions .cab-button")
  assert.deepEqual(calls,["strategy.read","strategy.approve"])
  assert.match(doc.querySelector(".st-ledger")!.textContent,/დამტკიცებულია/)
  assert.match(doc.querySelector(".st-summary")!.textContent,/მოქმედი სტრატეგია/)
})
