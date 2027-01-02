import assert from "node:assert/strict"
import test from "node:test"
import type { Pool } from "pg"
import { regularFeedPilot } from "../src/blueprints/social/regular-feed"
import { emptyDiscovery, publicDiscoveryPayload, type DiscoverySession } from "../src/blueprints/social/brand-discovery/model"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { createFacebook } from "../src/infrastructure/meta/facebook"
import { instagramResearch } from "../src/infrastructure/meta/instagram"
import { reviseDiscovery } from "../src/infrastructure/postgres/brand-discovery-store"
import { currentMarket } from "../src/application/brand-discovery/study-reuse"
import { understanding } from "./brand-discovery-fixture"
import { readChannelStudy, researchChannels, researchScope, studyCandidates } from "../src/infrastructure/postgres/channel-study"
import { withinStudio, withinFreeStudy } from "../src/infrastructure/postgres/studio-access"

const page = {id:"23456",businessId:"3456",name:"Private Page",businessName:"Private Business"}
const graph = {businessId:page.businessId,version:"v27.0",configId:"222",appId:"555",
  appSecret:"test-only",redirectUri:"https://app.unda.pro/api/meta/callback"}

const ig={pageId:page.id,id:"7654321",username:"private_shop",accountType:"UNKNOWN"} as const
const identity={id:ig.pageId,instagram_business_account:{id:ig.id,username:ig.username}}
test("Instagram research uses only the linked account and owner-matched, bounded media counters",async()=>{
  const calls:URL[]=[]
  const row={id:"300",owner:{id:ig.id},timestamp:"2021-01-01T00:00:00Z",media_product_type:"REELS",
    like_count:0,comments_count:-1,caption:"private caption"}
  const result=await instagramResearch("v27.0","private-token",ig,"private-secret",async(input,init)=>{
    const url=new URL(String(input))
    calls.push(url)
    assert.equal(url.origin,"https://graph.facebook.com")
    assert.equal(init?.method,"GET")
    assert.equal(init.redirect,"error")
    assert.equal(url.searchParams.has("access_token"),false)
    assert.doesNotMatch(url.href,/private|caption|permalink|media_url/)
    if(url.pathname.endsWith("/me"))return Response.json(identity)
    if(url.pathname.endsWith("/"+ig.id))return Response.json({id:ig.id,followers_count:0,media_count:67})
    if(url.pathname.endsWith("/media")){
      assert.equal(url.searchParams.get("limit"),"12")
      return Response.json({data:[row,row,{...row,id:"400",owner:{id:"666"}},{...row,id:"401",media_product_type:"STORY"},
        ...Array.from({length:15},(_,i)=>({...row,id:String(500+i)}))],paging:{next:"private"}})
    }
    if(url.pathname.endsWith("/300/insights"))return Response.json({data:[
      {name:"reach",period:"lifetime",values:[{value:18}]},{name:"views",period:"day",values:[{value:4}]}]})
    return Response.json({error:{code:200}},{status:403})
  })
  assert.deepEqual(calls.map(c=>c.pathname.slice(7)),["me",ig.id,ig.id+"/media","300/insights","500/insights","501/insights"])
  assert.equal(result?.currentFollowers,0)
  assert.equal(result.mediaCount,67)
  assert.equal(result.publishedSample.length,9)
  assert.deepEqual(result.publishedSample[0],{publishedAt:"2021-01-01T00:00:00.000Z",format:"REELS",
    likes:0,comments:null,reach:18,views:null,shares:null,saved:null})
  assert.equal(result.publishedSample[1]?.reach,null)
  assert.doesNotMatch(JSON.stringify(result),/private|7654321|23456/)
})

test("Instagram keeps proven counters if optional reads fail and rejects wrong account or unknown samples",async()=>{
  const run=async(...rows:unknown[])=>instagramResearch("v27.0","token",ig,"secret",async()=>{
    const item=rows.shift()
    return item ? Response.json(item) : Response.json({error:{code:10}},{status:403})
  })
  await assert.rejects(run({...identity,id:"1234"}))
  await assert.rejects(run(identity,{id:"1234",followers_count:1}))
  assert.equal(await run(identity),null)
  const minimal=await run(identity,{id:ig.id,followers_count:7})
  assert.equal(minimal?.currentFollowers,7)
  assert.equal(minimal.mediaCount,null)
  assert.deepEqual(minimal.publishedSample,[])
})

test("Page research requests bounded public counters, checks the current Page and drops raw Graph data",async()=>{
  const requests: URL[]=[]
  const graphClient=createFacebook(graph,async(input,init)=>{
    const url=new URL(String(input))
    requests.push(url)
    assert.equal(url.origin,"https://graph.facebook.com")
    assert.equal(init?.method,"GET")
    assert.equal(init?.redirect,"error")
    assert.equal(url.searchParams.has("access_token"),false)
    if(url.pathname==="/v27.0/me")return Response.json({id:page.id,name:page.name,followers_count:54})
    const post={id:"23456_321",created_time:"2021-01-02T03:04:05+0000",reactions:{summary:{total_count:0}},
      comments:{summary:{total_count:7},data:[{message:"sensitive"}]}}
    return Response.json({data:[post,post,{...post,id:"876_123"},{...post,id:"23456_876",comments:null}],
      paging:{next:"https://example.test/ignore"}})
  })
  const result=await graphClient.pageResearch("fixture",page)
  assert.deepEqual(requests.map(r=>r.pathname),["/v27.0/me","/v27.0/23456/published_posts"])
  assert.equal(requests[0]?.searchParams.get("fields"),"id,name,followers_count")
  assert.equal(requests[1]?.searchParams.get("limit"),"12")
  assert.equal(requests[1]?.searchParams.get("fields"),
    "id,created_time,reactions.limit(0).summary(true),comments.limit(0).summary(true)")
  assert.equal(result?.currentFollowers,54)
  assert.deepEqual(result.publishedSample,[
    {publishedAt:"2021-01-02T03:04:05.000Z",reactions:0,comments:7},
    {publishedAt:"2021-01-02T03:04:05.000Z",reactions:0,comments:null},
  ])
  assert.doesNotMatch(JSON.stringify(result),/fixture|sensitive|Private|ignore|23456_/)
})

test("no fallbacks to another Page, an unavailable sample is not zero followers",async()=>{
  let n=0
  const client=createFacebook(graph,async()=>{
    if(++n===1)return Response.json({id:"123",name:page.name})
    if(n===2)return Response.json({id:page.id,name:page.name})
    return Response.json({error:{code:200}},{status:403})
  })
  await assert.rejects(client.pageResearch("fixture",{...page,businessId:"777"}))
  assert.equal(n,0)
  await assert.rejects(client.pageResearch("fixture",page))
  assert.equal(n,1)
  assert.equal(await client.pageResearch("fixture",page),null)
  assert.equal(n,3)
})

// No provider or database calls. Simulate the same guarded snapshots the
// studio reads on start, owner confirmation, and a later change of channels.
test("Facebook-only research includes independent Instagram and LinkedIn advice before confirmation",async t=>{
  const previous={...process.env}
  process.env.BILLING_MODE="flitt-sandbox"
  process.env.UNDA_ACCESS_MODE="test"
  t.after(()=>{process.env=previous})
  const network=t.mock.method(globalThis,"fetch",async()=>{throw Error("unexpected provider")})
  const session:DiscoverySession={ownerId:"owner",brandId:"brand",id:"job",revision:1,status:"running",step:"audiences",
    payload:emptyDiscovery({website:"",language:"ka",notes:""}),error:null,updatedAt:"",leaseUntil:null}
  session.payload.understanding={name:"Shop"} as NonNullable<typeof session.payload.understanding>
  const pageAccount={provider:"meta-direct",channel:"facebook",account:page.id,id:"page",since:"111",profile:"",allowed:true,url:"private-url"}
  const accounts=[pageAccount]
  const pool={query:async(sql:string)=>{
    if(sql.includes("JOIN billing_access"))return {rows:[{name:"Shop"}]}
    if(sql.includes("WITH owned AS"))return {rows:accounts}
    if(sql.includes("FROM facebook_posts"))return {rows:[{measured_at:new Date(0),metrics:{comments:0,reach:37,author:"private"}}]}
    if(sql.includes("FROM brand_dossiers"))return {rows:[{session_id:"job",revision:1,payload:session.payload,confirmed_at:new Date(0)}]}
    if(sql.includes("FROM brand_discovery_events"))return {rows:[]}
    throw Error("unexpected database operation")
  }} as unknown as Pool
  const scope=()=>researchScope(pool,"owner","brand")
  const original=await scope()
  session.payload.paidResearch={...original,status:"queued",reports:[]}
  const calls:BrandModelCall[]=[]
  const reason:BrandReasoner=async <T,>(call:BrandModelCall)=>{
    calls.push(call)
    return {summary:"შეფასება",advice:"რეკომენდაცია",unknown:"დასაზუსტებელი",evidence:"საფუძველი"} as T
  }
  const run=()=>researchChannels(pool,"owner","brand",session,reason)
  await withinFreeStudy("owner","brand",{id:"job",token:"test"},()=>assert.rejects(run))
  await withinStudio("owner","other",()=>assert.rejects(run))
  assert.equal(calls.length,0)
  await withinStudio("owner","brand",async()=>{
    const ready=await run()
    assert.deepEqual(ready.active,["facebook"])
    assert.deepEqual(ready.reports.map(r=>[r.channel,r.connected]),[["facebook",true],["instagram",false],["linkedin",false]])
    assert.equal(calls.length,3)
    for(const call of calls){
      const input=JSON.stringify(call.input)
      assert.doesNotMatch(input,/private|23456|შეფასება/)
      if(call.step==="channel_research_facebook"){
        assert.equal(call.prompt.includes("competitors for attention"),regularFeedPilot)
        if (regularFeedPilot) assert.match(call.prompt,/Never assert audience overlap/)
        assert.match(input,/"reach":37/)
        assert.match(input,/1970-01-01/)
        assert.match(input,/"comments":0/)
      }else{
        assert.doesNotMatch(call.prompt,/competitors for attention/)
        assert.doesNotMatch(input,/"reach"/)
        assert.match(call.prompt,/how critical/)
        assert.match(call.prompt,/Do not infer that the brand lacks an account/)
      }
    }
    session.payload.paidResearch=ready
    session.payload.envelope={} as NonNullable<typeof session.payload.envelope>
    const after=()=>readChannelStudy(pool,"owner","brand")
    assert.equal((await after())?.status,"ready")
    assert.notEqual((await after())?.key,ready.key)
    assert.deepEqual((await after())?.reports,ready.reports)
    session.payload.ownerResponses=[{question:"clarify",answer:"update"}]
    assert.equal((await after())?.status,"queued")
    delete session.payload.ownerResponses
    accounts.push({...pageAccount,id:"ig",channel:"instagram",account:"987"})
    assert.equal((await after())?.status,"queued")
    session.payload.paidResearch={...original,status:"queued",reports:[]}
    await assert.rejects(run)
    assert.equal(calls.length,3)
    accounts.pop()
    const changed:BrandReasoner=async <T,>(call:BrandModelCall)=>{
      pageAccount.since="112"
      return reason<T>(call)
    }
    await assert.rejects(researchChannels(pool,"owner","brand",session,changed))
    assert.notEqual((await scope()).key,original.key)
  })
  assert.equal(network.mock.callCount(),0)
})

test("a newly linked account refreshes its own study, preserves dates and excludes changed grants or measurements", async t=>{
  const env={...process.env}
  process.env.BILLING_MODE="flitt-sandbox"
  process.env.UNDA_ACCESS_MODE="test"
  t.after(()=>{process.env=env})
  const network=t.mock.method(globalThis,"fetch",async()=>{throw Error("unexpected provider")})
  const account={provider:"meta-direct",channel:"facebook",account:page.id,id:"page",since:"111",profile:"",allowed:true,url:null}
  const accounts=[account]
  let reach=17
  const pool={query:async(sql:string)=>{
    if(sql.includes("JOIN billing_access"))return {rows:[{name:"Shop"}]}
    if(sql.includes("WITH owned AS"))return {rows:accounts}
    if(sql.includes("FROM facebook_posts"))return {rows:[{measured_at:new Date(0),metrics:{reach}}]}
    throw Error("unexpected database operation")
  }} as unknown as Pool
  const p=emptyDiscovery({website:"",language:"ka",notes:"Shop"})
  p.understanding=understanding
  const session:DiscoverySession={ownerId:"u",brandId:"b",id:"job",revision:1,status:"running",step:"audiences",
    payload:p,error:null,updatedAt:"",leaseUntil:null}
  const current=()=>researchScope(pool,"u","b")
  const at=new Date().toISOString()
  const peer={name:"Other",url:"https://competitor.example/",offer:"Service",price:null,contrast:"Observation"}
  const calls:string[]=[]
  const reason:BrandReasoner=async <T,>(call:BrandModelCall)=>{
    calls.push(call.step)
    assert.doesNotMatch(JSON.stringify(call.input),/researchMemo|previousReport|grantId/)
    if(call.step==="market_review")return {local:[peer],international:[]} as T
    return {summary:call.step,evidence:"საფუძველი",advice:"რჩევა",unknown:"დასაზუსტებელი"} as T
  }
  await withinStudio("u","b",async()=>{
    p.paidResearch={...await current(),status:"queued",reports:[]}
    p.marketReview=await currentMarket(session,p,reason,[],at)
    const channels={}
    p.paidResearch=await researchChannels(pool,"u","b",session,reason,channels)
    p.researchMemo!.channels=channels
    assert.equal(calls.length,4)
    accounts.push({...account,channel:"instagram",account:"987",id:"ig",allowed:false})
    const scope=await current()
    const carry=()=>studyCandidates(pool,"u","b",p,scope)
    const memo=await carry()
    assert.ok(memo)
    account.since="112"
    assert.equal(await studyCandidates(pool,"u","b",p,await current()),undefined)
    account.since="111"
    // Simulate the different object key order after a JSONB round trip.
    const reread=<T,>(data:T):T=>JSON.parse(JSON.stringify(data,(_,v:unknown)=>
      v && typeof v==="object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v))
    const next=emptyDiscovery(reread(p.input))
    next.understanding=reread(p.understanding)
    next.researchMemo=reread(memo)
    next.paidResearch={...scope,status:"queued",reports:[]}
    const updated={...session,payload:next,revision:2}
    calls.length=0
    next.marketReview=await currentMarket(updated,next,reason,[],at)
    assert.equal(next.marketReview.checkedAt,at)
    const run=()=>researchChannels(pool,"u","b",updated,reason)
    const done=await run()
    assert.deepEqual(calls,["channel_research_instagram"])
    assert.deepEqual(done.reports.map(r=>r.connected),[true,true,false])
    assert.equal(publicDiscoveryPayload(next).researchMemo,undefined)
    reach=18
    calls.length=0
    await run()
    assert.deepEqual(calls.sort(),["channel_research_facebook","channel_research_instagram"])
    calls.length=0
    await currentMarket({...updated,brandId:"other"},structuredClone(next),reason,[],at)
    await currentMarket(updated,structuredClone(next),reason,[peer],at)
    await currentMarket(updated,structuredClone(next),reason,[],new Date(Date.parse(at)+86400000).toISOString())
    assert.deepEqual(calls,["market_review","market_review","market_review"])
    p.marketReview.checkedAt="2001-01-01T00:00:00Z"
    assert.equal(await carry(),undefined)
    accounts.pop()
    await assert.rejects(run)
  })
  assert.equal(network.mock.callCount(),0)
})

test("a business correction invalidates paid results without losing the selected grant or changing legacy free drafts", async()=>{
  const p=emptyDiscovery({website:"",language:"ka",notes:"Shop"})
  p.paidResearch={key:"grant",active:["facebook"],status:"ready",reports:[
    {channel:"facebook",connected:true,summary:"prior",evidence:"prior",advice:"prior",unknown:"prior"},
  ]}
  p.marketReview={checkedAt:new Date().toISOString(),local:[],international:[]}
  p.researchMemo={marketKey:"old"}
  const saved:DiscoverySession["payload"][]=[]
  const client={release(){},query:async(sql:string,args:string[])=>{
    if(sql.includes("count(*)"))return {rows:[{count:0}]}
    if(sql.includes("FOR UPDATE OF s"))return {rows:[{id:"job",brand_id:"b",owner_user_id:"u",revision:1,
      status:"ready",step:"ready",payload:p,updated_at:new Date(),lease_until:null}]}
    if(sql.startsWith("UPDATE brand_discovery_sessions")){
      assert.equal(args[2],"understanding")
      saved.push(JSON.parse(args[1]!))
    }
    return {rows:[]}
  }}
  const pool={connect:async()=>client} as unknown as Pool
  const change=()=>reviseDiscovery(pool,"u","job",1,{kind:"business",note:"A new line of products"})
  await change()
  assert.deepEqual(saved[0]?.paidResearch,{key:"grant",active:["facebook"],status:"queued",reports:[]})
  assert.equal(saved[0]?.marketReview,undefined)
  assert.equal(saved[0]?.researchMemo,undefined)
  delete p.paidResearch
  delete p.researchMemo
  await change()
  assert.equal(saved[1]?.paidResearch,undefined)
  assert.deepEqual(saved[1]?.marketReview,p.marketReview)
})
