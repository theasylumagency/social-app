import test from "node:test"
import assert from "node:assert/strict"
import { presentOutline, workProgress } from "../src/lib/brand/outline-document"

const run={id:"r",week:"2026-12-28",payload:{basis:{payload:{understanding:{name:"Sample"}}},plan:{objective:{objective:"მიზანი"}}}}
const post=(channel:string,key:string,dayOffset:number)=>({title:key,channels:[{channel}],creativeDirectionKey:key,
  why:"მიზეზი",dayOffset,format:"reel",brief:"INTERNAL"})
const source={sourceId:"private-id",share:"INTERNAL",visualPreview:"სიუჟეტი."}
const work={active:["facebook","instagram"],ideas:[{}],first:{facebook:{reason:"დასაწყისი. "+"ა".repeat(639)}},replies:{},
  selections:{a:source,b:source,c:{...source,sourceId:"another"}},confirmation:{lead:"შესავალი.",result:"შედეგი.",comparison:"შეფასება."}}
const payload={studioReview:true,studioPause:true,editorial:work,copies:{},outline:{posts:[post("facebook","a",6),post("instagram","b",1),post("instagram","c",2)]}}
const batch={runId:"r",payload,step:"writing",status:"running"}
const task={id:"review",postKeys:["p1"],owner:"brand",action:"დააზუსტე."}
type Args=Parameters<typeof presentOutline>
test("owner projection uses publication dates and actual agreed assets, with no internal checklist or answered requests",()=>{
  const tasks=[task,task,{...task,action:"INTERNAL",owner:"team"},{...task,action:"INTERNAL",answer:"done"},{...task,action:"INTERNAL",invalid:true}]
  const data=presentOutline(run as unknown as Args[0],batch as unknown as Args[1],tasks as unknown as Args[2]).presentation!
  assert.deepEqual(data.items.map(i=>i.date),["2026-12-29","2026-12-30","2027-01-03"])
  assert.deepEqual(data.items.map(i=>i.sharedWith),[["facebook"],undefined,["instagram"]])
  assert.deepEqual(data.items.map(i=>i.needs),[undefined,undefined,["დააზუსტე."]])
  assert.deepEqual(data.channels.map(i=>i.count),[1,2])
  assert.equal(data.channels[0]!.reason,"დასაწყისი.")
  assert.equal(data.items[2]!.visual,"სიუჟეტი.")
  assert.doesNotMatch(JSON.stringify(data),/INTERNAL|private-id/)
  assert.deepEqual(presentOutline(run as unknown as Args[0],{...batch,runId:"other"} as unknown as Args[1],[]),{})
})
test("progress reflects saved stages and never reveals ideas before review",()=>{
  const draft={...batch,step:"outline",payload:{...payload,studioPause:false,editorial:{...work,confirmation:undefined}}}
  const visible=presentOutline(run as unknown as Args[0],draft as unknown as Args[1],[])
  assert.equal(visible.presentation,undefined)
  assert.equal(visible.progress?.phase,"outline")
  assert.match(visible.progress!.detail,/Facebook/)
  assert.equal(workProgress({...draft,step:"writing"} as unknown as Args[1]).phase,"copy")
})
