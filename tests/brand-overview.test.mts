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
function accounts(query:Readonly<Record<string,string>>,data:unknown[],nextCursor:string|null=null) {
  return {status:200,data:{data,pagination:{hasMore:!!nextCursor,nextCursor},
    meta:{entity:"accounts",attribution:query.attribution,granularity:query.granularity,groupBy:"account",stale:false}}}
}
const client:Parameters<typeof readSeries>[0]={async request({query:q,path,method}){
  assert.equal(path,"metrics/accounts")
  assert.equal(method,"GET")
  assert.equal(q?.accountId,"a1")
  assert.equal(q?.origin,"all")
  assert.equal(q?.groupBy,"account")
  const account={accountId:"a1",profileId:"p1",platform:"instagram"}
  if(q!.metrics==="followers")return accounts(q!,[{...account,date:last,metrics:{followers:15}}])
  const data=Array.from({length:3},(_,i)=>({
    date:shift(last,i-2),...account,
    metrics:q?.attribution==="received"?{views:i===1?0:45,likes:4,comments:0,shares:1,followers:[15,12,13][i],postCount:99}:
      {postCount:i,views:2000,likes:50,comments:2,shares:8}
  }))
  return accounts(q!,data.filter(r=>r.date>=q!.fromDate!&&r.date<=q!.toDate!))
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
  const empty=await readSeries({async request({query}){return accounts(query!,[])}},scope,last,last)
  assert.deepEqual(empty.points,[emptyPoint(last)])
})
test("fail closed on wrong account/channel/profile, incomplete results and missing grants",async()=>{
  for(const field of ["accountId","profileId","platform","hasMore"]){
    await assert.rejects(readSeries({async request({query}){
      const response=accounts(query!,[{date:last,accountId:"a1",profileId:"p1",platform:"instagram",metrics:{},[field]:"other"}])
      if(field==="hasMore")response.data.pagination.hasMore=true
      return response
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
  assert.ok(doc.querySelector(".ov-graphite .ov-traces"))
  await press(".ov-chart-switch button:last-child")
  assert.equal(doc.querySelectorAll(".ov-column").length,14)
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
  assert.equal(doc.querySelector(".ov-stats"),null)
  assert.equal(doc.querySelector(".ov-plot"),null)
  assert.ok(doc.querySelector(".ov-setup"))
  assert.equal(doc.querySelector(".ov-empty a")?.getAttribute("href"),"/cabinet?tab=connections")
  assert.equal(requests,2)
})

test("Facebook Page history remains available without imported posts; only verified zero totals fill sparse publication days",async()=>{
  const scopeFB={...scope,channel:"facebook" as const}
  const api:typeof client={async request({path,query}){
    assert.equal(query!.accountId,"a1")
    if(path==="metrics/accounts"){
      const metrics=query!.metrics==="followers"?{followers:210}:{postCount:0}
      return accounts(query!,query!.granularity==="day"?[]:[{date:last,accountId:"a1",profileId:"p1",platform:"facebook",metrics}])
    }
    assert.equal(path,"metrics/insights")
    assert.equal(query!.granularity,"day")
    const data=Array.from({length:3},(_,i)=>({date:shift(last,i-2),metrics:{
      page_media_view:[12,27,0][i],page_post_engagements:[0,4,2][i],page_follows:[211,208,210][i]}}))
    return {status:200,data:{data,meta:{entity:"insights",accountId:"a1",platform:"facebook",granularity:"day",unavailableMetrics:[]},
      pagination:{hasMore:false,nextCursor:null}}}
  }}
  const data=await readSeries(api,scopeFB,shift(last,-1),last)
  assert.equal(data.currentFollowers,210)
  assert.deepEqual(data.points[0],{date:shift(last,-1),posts:0,views:27,engagement:4,followers:-3})
  assert.deepEqual(data.points[1],{date:last,posts:0,views:0,engagement:2,followers:2})
  await assert.rejects(readSeries(api,{...scopeFB,account:"different"},shift(last,-1),last))
})

test("LinkedIn account metrics paginate, split long comparisons and preserve unavailable views",async()=>{
  const li={...scope,channel:"linkedin" as const}
  const windows:string[]=[]
  const account={accountId:"a1",profileId:"p1",platform:"linkedin"}
  const api:typeof client={async request({path,query:q}){
    assert.equal(path,"metrics/accounts")
    if(q!.metrics==="followers")return accounts(q!,[{...account,date:last,metrics:{followers:91}}])
    if(q!.attribution==="publish"){
      assert.equal(q!.metrics,"postCount")
      const date=q!.cursor?last:q!.fromDate!
      return accounts(q!,[{...account,date,metrics:{postCount:q!.cursor?3:0}}],q!.cursor||q!.granularity==="total"?null:"next-publications")
    }
    windows.push(q!.fromDate!)
    const data=[shift(last,-1),last].filter(date=>date>=q!.fromDate!&&date<=q!.toDate!).map(date=>({
      ...account,date,metrics:{impressions:994,views:null,followers:date===last?91:89,likes:2,comments:0,shares:1}
    }))
    return accounts(q!,data)
  }}
  const s=await readSeries(api,li,shift(last,-179),last)
  assert.equal(s.channel,"linkedin")
  assert.equal(s.currentFollowers,91)
  assert.deepEqual(windows,[shift(last,-180),shift(last,-88)])
  assert.deepEqual(s.points.at(-1),{date:last,posts:3,views:null,engagement:3,followers:2})
  assert.equal(s.points.at(-2)?.posts,null)
})

test("a Facebook report with a mismatched account id is rejected, even on a quiet day",async()=>{
  await assert.rejects(readSeries({async request(){
    return {status:200,data:{data:[],meta:{entity:"insights",accountId:"foreign",platform:"facebook",granularity:"day"},
      pagination:{hasMore:false,nextCursor:null}}}
  }},{...scope,channel:"facebook"},last,last),/Invalid Page insights/)
})
