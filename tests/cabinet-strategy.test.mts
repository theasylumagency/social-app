import test from "node:test"
import assert from "node:assert/strict"
import {shift,type Series} from "../src/application/analytics/brand-overview"
import {assess,comparison,lastSunday,propose,weekly,type Frame} from "../src/lib/brand/strategy"
import type {Evidence} from "../src/lib/brand/portrait"
import {parseStrategy} from "../src/infrastructure/postgres/cabinet-strategy-store"
import {readSeries} from "../src/infrastructure/zernio/brand-overview"

const end="2026-12-13"
const evidence:Evidence={host:"",site:null,observed:"",status:"absent",saved:false,accounts:[],answers:{topic:null,voice:null},history:[]}
const frame=(nums:(number|null)[],posts:number|null=2):Frame=>({
  status:"ready",channels:["facebook"],byChannel:[],
  weeks:nums.map((views,i)=>({date:shift(end,(i-7)*7),posts,views,engagement:views}))})
const plan=propose("test",evidence,frame([120,120,120,120,120,120,120,10000]),"awareness")
test("calendar boundaries exclude incomplete weeks, including Sunday and year rollover",()=>{
  assert.equal(lastSunday(new Date("2026-12-13T23:59:59Z")),"2026-12-06")
  assert.equal(lastSunday(new Date("2026-12-14T00:00:00Z")),end)
  assert.equal(lastSunday(new Date("2027-01-01T00:00:00Z")),"2026-12-27")
})
test("before any approval, history is factual. Zero, unknown and negative changes stay separate",()=>{
  const sample:Series={channel:"facebook",points:Array.from({length:55},(_,i)=>({
    date:shift(end,i-54),views:0,engagement:0,posts:null,followers:-1}))}
  const result=weekly({status:"ready",series:[sample]},end)
  assert.equal(result[0]?.views,null)
  assert.equal(result.at(-1)?.views,0)
  assert.equal(result.at(-1)?.posts,null)
  assert.equal(weekly({status:"ready",series:[]},end)[7]?.views,null)
  assert.equal(propose("a",evidence,frame(Array(8).fill(0))).threshold,null)
  assert.equal(assess(plan,frame(Array(8).fill(0)),"2026-12-07"),null)
  assert.match(comparison(frame([136,132,138,141,144,147,150,102]).weeks,"views"),/135[,.]75/)
})
test("sparse provider totals do not add zeroes before coverage exists",async()=>{
  const scope={channel:"facebook" as const,account:"a",id:"i",profile:"p",allowed:true}
  const series=await readSeries({async request({path,query}){
    const pagination={hasMore:false,nextCursor:null}
    if(path==="metrics/accounts"){
      const data=query?.granularity==="total"&&query.metrics==="postCount"?
        [{date:query.fromDate,accountId:"a",profileId:"p",platform:"facebook",metrics:{postCount:0}}]:[]
      return {status:200,data:{data,pagination,meta:{entity:"accounts",groupBy:"account",
        attribution:"publish",granularity:query?.granularity,stale:false}}}
    }
    assert.equal(path,"metrics/insights")
    return {status:200,data:{data:[{date:end,metrics:{page_media_view:0}}],pagination,
      meta:{entity:"insights",accountId:"a",platform:"facebook",granularity:"day",unavailableMetrics:[]}}}
  }},scope,shift(end,-1),end)
  assert.deepEqual(series.points.map(p=>p.posts),[null,0])
})
test("a spike, one decline, consecutive weak weeks, gaps and execution gaps have distinct explanations",()=>{
  assert.equal(plan.threshold,90)
  const evaluate=(last:(number|null)[],posts:number|null=2,date="2026-10-10")=>
    assess(plan,frame([120,120,120,120,120,...last],posts),date)
  assert.equal(evaluate([120,120,600])?.state,"continue")
  assert.match(evaluate([120,150,102])!.title,/32%/)
  assert.equal(evaluate([120,120,70])?.state,"continue")
  assert.equal(evaluate([120,80,70])?.state,"watch")
  assert.equal(evaluate([80,80,70])?.state,"change")
  assert.equal(evaluate([80,80,70],0)?.state,"watch")
  assert.equal(evaluate([80,80,70],null)?.state,"watch")
  assert.equal(evaluate([80,80,70],1,"2026-11-25")?.state,"watch")
  assert.equal(evaluate([80,null,70])?.state,"continue")
  assert.equal(evaluate([80,80,null]),null)
  assert.equal(evaluate([80,80,90])?.state,"continue")
})
test("untrusted proposals cannot carry approval payloads, invalid fields or blank comments",()=>{
  const form=new FormData()
  form.set("action","strategy.revise");form.set("version","f".repeat(64));form.set("format","single")
  form.set("priority","constructor");form.set("reason","more readers")
  assert.equal(parseStrategy(form),null)
  form.set("priority","dialogue");form.set("reason","   ")
  assert.equal(parseStrategy(form),null)
  form.set("action","strategy.approve");form.set("plan","spoofed")
  assert.deepEqual(parseStrategy(form),{action:"approve",version:"f".repeat(64)})
})
