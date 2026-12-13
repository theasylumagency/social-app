import assert from "node:assert/strict"
import test from "node:test"
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { JSDOM } from "jsdom"
import { Overview } from "../src/app/cabinet/overview"
import { emptyPoint, shift, validPeriod, windowData, type Series } from "../src/application/analytics/brand-overview"
import { readSeries, brandReport } from "../src/infrastructure/zernio/brand-overview"
import { ZernioClientError } from "../src/infrastructure/zernio/client"

const last="2026-12-12"
const scope={id:"binding",account:"a1",profile:"p1",channel:"instagram" as const,allowed:true}
const client:Parameters<typeof readSeries>[0]={async request({query:q,path,method}){
  if(path==="accounts/follower-stats")return {status:200,data:{accounts:[{_id:"a1",platform:"instagram",isActive:true,currentFollowers:15}]}}
  if(path==="analytics/daily-metrics"){
    assert.equal(q?.source,"all")
    assert.equal(q?.attribution,"publish")
    return {status:200,data:{dailyData:[{date:shift(last,-1),postCount:1},{date:last,postCount:2}].filter(r=>r.date>=q!.fromDate!)}}
  }
  assert.equal(path,"metrics/accounts")
  assert.equal(method,"GET")
  assert.equal(q?.accountId,"a1")
  assert.ok(!q?.source)
  const data=Array.from({length:3},(_,i)=>({
    date:shift(last,i-2),accountId:"a1",platform:"instagram",profileId:"p1",
    metrics:q?.attribution==="received"?{views:i===1?0:45,likes:4,comments:0,shares:1,followers:[15,12,13][i],postCount:99}:
      {postCount:i,views:2000,likes:50,comments:2,shares:8}
  }))
  return {status:200,data:{data:data.filter(r=>r.date>=q!.fromDate!&&r.date<=q!.toDate!),pagination:{hasMore:false}}}
}}
test("calendar guards, UTC leap days, and equal comparison windows",()=>{
  assert.equal(shift("2024-03-01",-1),"2024-02-29")
  assert.equal(validPeriod(last,last,last),true)
  for(const [from,to] of [["2026-02-29",last],[last,shift(last,-1)],[last,shift(last,1)],[shift(last,-90),last],["",last]] as const)
    assert.equal(validPeriod(from,to,last),false)
  const data=windowData([],"2026-12-06",last)
  assert.equal(data.previous[0]!.date,"2026-11-29")
  assert.equal(data.previous.at(-1)!.date,"2026-12-05")
  assert.deepEqual(data.total,emptyPoint("2026-12-06"))
})
test("published vs received, explicit zero and net negative followers",async()=>{
  const s=await readSeries(client,scope,shift(last,-1),last)
  assert.equal(s.currentFollowers,15)
  assert.deepEqual(s.points[0],{date:"2026-12-11",posts:1,views:0,engagement:5,followers:-3})
  assert.deepEqual(s.points[1],{date:last,posts:2,views:45,engagement:5,followers:1})
  const report=windowData([s,{...s,channel:"facebook"}],last,last)
  assert.equal(report.total.posts,4)
  assert.equal(report.total.views,90)
  assert.equal(report.before.views,0)
  assert.equal(report.before.followers,-6)
})
test("a missing account, day or metric cannot be counted as a zero",async()=>{
  const s=await readSeries(client,scope,shift(last,-1),last)
  const totals=windowData([s,{channel:"instagram",points:[{...s.points[1]!,views:null}]}],last,last)
  assert.equal(totals.total.views,null)
  assert.equal(totals.total.posts,4)
  assert.equal(totals.before.posts,null)
  const empty=await readSeries({async request(){return {status:200,data:{data:[],pagination:{hasMore:false}}}}},scope,last,last)
  assert.deepEqual(empty.points,[emptyPoint(last)])
})
test("fail closed on wrong account/channel/profile, incomplete results and missing grants",async()=>{
  for(const field of ["accountId","profileId","platform","hasMore"]){
    await assert.rejects(readSeries({async request(){
      return {status:200,data:{data:[{date:last,accountId:"a1",profileId:"p1",platform:"facebook",metrics:{},[field]:"other"}],pagination:{hasMore:field==="hasMore"}}}
    }},scope,last,last))
  }
  let calls=0
  const denied={async request():Promise<never>{calls++;throw new ZernioClientError("http",403)}}
  assert.equal((await brandReport(denied,"user","brand",[{...scope,allowed:false}],last,last)).status,"access")
  assert.equal(calls,0)
  assert.equal((await brandReport(client,"user","brand",[scope],last,last)).status,"ready")
  assert.equal((await brandReport(denied,"another","brand",[scope],last,last)).status,"access")
  assert.equal((await brandReport(denied,"user","other",[scope],last,last)).status,"access")
  assert.equal((await brandReport(denied,"user","brand",[{...scope,id:"new"}],last,last)).status,"access")
})
test("real component: periods, date picker, metric selection, pending work and empty connection",async t=>{
  const dom=new JSDOM("<!DOCTYPE html><div id='root'></div>",{url:"https://app.unda.pro/cabinet"})
  const {window}=dom,doc=window.document
  const sample:Series={channel:"facebook",points:Array.from({length:90},(_,i)=>({
    date:shift(last,i-89),posts:i%2,views:20,engagement:5,followers:-1
  }))}
  let requests=0
  const globals={window,document:doc,navigator:window.navigator,IS_REACT_ACT_ENVIRONMENT:true,self:window,
    FormData:window.FormData,fetch:async()=>{requests++;return Response.json({status:"ready",series:[sample]})}}
  const originals=Object.keys(globals).map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)] as const)
  for(const [key,value] of Object.entries(globals))Object.defineProperty(globalThis,key,{configurable:true,value})
  const root=createRoot(doc.getElementById("root")!)
  t.after(async()=>{
    await act(async()=>root.unmount());window.close()
    for(const [key,descriptor] of originals)if(descriptor)Object.defineProperty(globalThis,key,descriptor);else Reflect.deleteProperty(globalThis,key)
  })
  const view=(connected=true)=>createElement(Overview,{key:String(connected),brandId:"b",brandName:"ბრენდი",
    accounts:connected?["facebook"]:[],last,initial:{from:shift(last,-6),to:last},details:false},"დასადასტურებელი")
  const press=async(selector:string)=>act(async()=>doc.querySelector<HTMLButtonElement>(selector)!.click())
  const value=()=>doc.querySelector(".ov-stats button[aria-pressed=true] strong")!.textContent
  await act(async()=>root.render(view()))
  assert.equal(value(),"140")
  assert.equal(doc.querySelectorAll(".ov-bin").length,7)
  await press(".ov-dates div button:nth-child(3)")
  assert.equal(value(),"600")
  await press(".ov-stats button:last-child")
  assert.match(value(),/-30/)
  await press(".ov-dates div button:first-child")
  assert.equal(value(),"-1")
  assert.equal(requests,1)
  await press(".ov-calendar")
  doc.querySelector<HTMLInputElement>("[name=start]")!.value="2026-12-03"
  doc.querySelector<HTMLInputElement>("[name=end]")!.value="2026-12-01"
  await press(".ov-custom button")
  assert.ok(doc.querySelector("[role=alert]"))
  doc.querySelector<HTMLInputElement>("[name=end]")!.value="2026-12-06"
  await press(".ov-custom button")
  assert.equal(value(),"-4")
  assert.match(doc.body.textContent,/დასადასტურებელი/)
  assert.match(doc.querySelector(".ov-bottom a")!.getAttribute("href")!,/from=2026-12-03&to=2026-12-06/)
  assert.equal(requests,2)
  await act(async()=>root.render(view(false)))
  assert.equal(value(),"—")
  assert.equal(doc.querySelector(".ov-empty a")?.getAttribute("href"),"/cabinet?tab=connections")
  assert.equal(requests,2)
})

test("Facebook Page history remains available without imported posts; only verified zero totals fill sparse publication days",async()=>{
  const scopeFB={...scope,channel:"facebook" as const}
  const points=(values:number[])=>({values:values.map((value,i)=>({date:shift(last,i-2),value}))})
  const api:typeof client={async request({path,query}){
    if(path==="accounts/follower-stats")return {status:200,data:{accounts:[{_id:"a1",platform:"facebook",isActive:true,currentFollowers:210}]}}
    if(path==="analytics/daily-metrics")return {status:200,data:{dailyData:[],totals:{postCount:0}}}
    assert.equal(path,"analytics/facebook/page-insights")
    assert.equal(query!.accountId,"a1")
    return {status:200,data:{success:true,platform:"facebook",accountId:"a1",metricType:"time_series",metrics:{
      page_media_view:points([12,27,0]),page_post_engagements:points([0,4,2]),page_follows:points([211,208,210])}}}
  }}
  const data=await readSeries(api,scopeFB,shift(last,-1),last)
  assert.equal(data.currentFollowers,210)
  assert.deepEqual(data.points[0],{date:shift(last,-1),posts:0,views:27,engagement:4,followers:-3})
  assert.deepEqual(data.points[1],{date:last,posts:0,views:0,engagement:2,followers:2})
  await assert.rejects(readSeries(api,{...scopeFB,account:"different"},shift(last,-1),last))
})
