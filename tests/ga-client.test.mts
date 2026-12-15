import test,{type TestContext} from "node:test"
import assert from "node:assert/strict"
import {exchange,googleUrl,GAError,listStreams,refresh,report,type Stream} from "../src/lib/brand/ga-client"

const client={clientId:"client-id",clientSecret:"private-secret",redirectUri:"https://app.unda.pro/cabinet/brand"}
const verifier="dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
const scope="https://www.googleapis.com/auth/analytics.readonly"
const url="https://oauth2.googleapis.com/token"
const stream:Stream={property:"110",stream:"22",host:"example.org",name:"Site"}
const stats=()=>report("private-token",stream,"2026-11-01","2026-11-30")
function mock(t:TestContext,handler:(url:URL,opts:RequestInit)=>Response|Promise<Response>){
  const calls:{url:URL;opts:RequestInit}[]=[]
  t.mock.method(globalThis,"fetch",async (input:string,opts:RequestInit)=>{
    const url=new URL(input)
    calls.push({url,opts})
    return handler(url,opts)
  })
  return calls
}
const kind=(kind:GAError["kind"])=>(e:unknown)=>e instanceof GAError&&e.kind===kind&&!String(e).includes("private")

test("Google requests only Analytics read access, PKCE, account selection and offline consent",async t=>{
  const auth=new URL(googleUrl(client,"state",verifier))
  assert.equal(auth.origin+auth.pathname,"https://accounts.google.com/o/oauth2/v2/auth")
  assert.equal(auth.searchParams.get("scope"),scope)
  assert.equal(auth.searchParams.get("code_challenge_method"),"S256")
  assert.equal(auth.searchParams.get("code_challenge"),"E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
  assert.equal(auth.searchParams.get("state"),"state")
  assert.equal(auth.searchParams.get("prompt"),"select_account consent")
  assert.equal(auth.searchParams.get("access_type"),"offline")
  assert.equal(auth.searchParams.get("redirect_uri"),client.redirectUri)
  assert.ok(!auth.href.includes(client.clientSecret)&&!auth.href.includes(verifier))
  assert.throws(()=>googleUrl(client,"state","short"),kind("setup"))
  const calls=mock(t,(_u,opts)=>Response.json((opts.body as URLSearchParams).has("code")?
    {access_token:"token-a",refresh_token:"token-r",scope,token_type:"Bearer"}:{access_token:"token-b"}))
  assert.deepEqual(await exchange(client,"code",verifier),{access:"token-a",refresh:"token-r"})
  assert.equal(await refresh(client,"token-r"),"token-b")
  for(const c of calls){
    assert.equal(c.url.href,url)
    assert.equal(c.opts.redirect,"error")
    assert.equal(c.opts.cache,"no-store")
    assert.equal(c.opts.method,"POST")
    assert.ok(c.opts.signal)
    assert.equal((c.opts.body as URLSearchParams).get("client_secret"),client.clientSecret)
  }
  const body=calls[0]!.opts.body as URLSearchParams
  assert.equal(body.get("code_verifier"),verifier)
  assert.equal(body.get("redirect_uri"),client.redirectUri)
  assert.equal(body.get("grant_type"),"authorization_code")
  assert.equal((calls[1]!.opts.body as URLSearchParams).get("grant_type"),"refresh_token")
})

test("missing consent, no refresh token, disabled services and network errors stay separate and redacted",async t=>{
  const responses=[
    Response.json({access_token:"private-token",scope}),
    Response.json({access_token:"private-token",refresh_token:"private",scope:"openid"}),
    Response.json({access_token:"private-token",refresh_token:"private",scope:scope+" https://www.googleapis.com/auth/analytics.edit"}),
    Response.json({error:"invalid_grant",error_description:"private-detail"},{status:400}),
    Response.json({error:{details:[{reason:"SERVICE_DISABLED"}]}},{status:403}),
    Response.json({error:{message:"private"}},{status:429}),
    new Response("private".repeat(330000))
  ]
  mock(t,()=>{
    const res=responses.shift()
    if(!res)throw new Error("private network details")
    return res
  })
  for(const e of ["access","access","access","access","setup","temporary","temporary","temporary"] as const)
    await assert.rejects(exchange(client,"test",verifier),kind(e))
})

function fixture(property:string,id:string,domain:string,displayName="Public site"){
  return {name:"properties/"+property+"/dataStreams/"+id,displayName,type:"WEB_DATA_STREAM",webStreamData:{defaultUri:domain}}
}
test("stream picker isolates the matching brand even when another property is visible",async t=>{
  const calls=mock(t,u=>{
    if(u.pathname.endsWith("/accountSummaries"))return Response.json({accountSummaries:[{propertySummaries:[
      {property:"properties/110"},{property:"properties/111"},{property:"properties/110"},{property:"properties/11/other"}
    ]}]})
    if(u.pathname.endsWith("111/dataStreams"))return Response.json({error:{status:"PERMISSION_DENIED"}},{status:403})
    if(u.searchParams.has("pageToken"))return Response.json({dataStreams:[
      fixture("110","22","https://WWW.Example.org/work?key=private"),
      fixture("110","23","https://example.org.evil.org"),
      fixture("110","24","https://sub.example.org"),
      fixture("110","25",""),
      fixture("110","26","https://example.org@other.org"),
      fixture("111","27","https://example.org"),
      {...fixture("110","28","https://example.org"),type:"ANDROID_APP_DATA_STREAM"}
    ]})
    return Response.json({nextPageToken:"next-page"})
  })
  assert.deepEqual(await listStreams("private-token","www.example.org"),{items:[{...stream,name:"Public site"}],next:""})
  assert.equal(calls.length,4)
  for(const c of calls){
    assert.equal(c.url.hostname,"analyticsadmin.googleapis.com")
    assert.equal(new Headers(c.opts.headers).get("authorization"),"Bearer private-token")
    assert.ok(!c.url.href.includes("private"))
  }
})

test("agencies can page through large accounts with bounded parallel lookups",async t=>{
  let concurrent=0,peak=0
  const lookedUp:string[]=[]
  mock(t,async u=>{
    if(u.pathname.endsWith("/accountSummaries")){
      const more=u.searchParams.get("pageToken")==="second"
      return Response.json({accountSummaries:[{propertySummaries:more?[{property:"properties/99"}]:
        Array.from({length:14},(_,i)=>({property:"properties/"+(i+1),displayName:i===13?"example.org":"Other"}))}],
        nextPageToken:more?"":"second"})
    }
    const prop=u.pathname.split("/")[3]!
    lookedUp.push(prop)
    peak=Math.max(peak,++concurrent)
    await new Promise(resolve=>setImmediate(resolve))
    concurrent--
    return Response.json({dataStreams:[fixture(prop,"1",["14","99"].includes(prop)?"example.org":"another.site")]})
  })
  const first=await listStreams("token","example.org")
  assert.equal(first.items[0]!.property,"14")
  assert.equal(lookedUp[0],"14")
  assert.equal(lookedUp.length,12)
  assert.ok(first.next)
  const second=await listStreams("token","example.org",first.next)
  assert.deepEqual(second.items,[])
  assert.ok(second.next)
  const third=await listStreams("token","example.org",second.next)
  assert.equal(third.next,"")
  assert.equal(third.items[0]!.property,"99")
  assert.equal(peak,3)
  assert.equal(new Set(lookedUp).size,15)
  await assert.rejects(listStreams("token","example.org","bad"),kind("access"))
})

const metrics=(...numbers:number[])=>({metricValues:numbers.map(n=>({value:String(n)}))})
const event=(name:string,count:number)=>({...metrics(count),dimensionValues:[{value:name}]})
test("all reports are scoped to the selected stream and host, with only the social total filtered by channel",async t=>{
  const calls=mock(t,(_u,o)=>{
    const q=JSON.parse(String(o.body))
    return Response.json({rows:q.dimensions.length?[event("purchase",4),event("generate_lead",11)]:
      q.metrics.length===1?[metrics(16)]:[metrics(73,25)]})
  })
  assert.deepEqual(await stats(),{sessions:73,social:16,engaged:25,leads:11,purchases:4,partial:false})
  assert.equal(calls.length,3)
  for(const {url,opts} of calls){
    assert.equal(url.href,"https://analyticsdata.googleapis.com/v1beta/properties/110:runReport")
    assert.equal(opts.method,"POST")
    assert.equal(new Headers(opts.headers).get("authorization"),"Bearer private-token")
    const query=JSON.parse(String(opts.body))
    assert.deepEqual(query.dateRanges,[{startDate:"2026-11-01",endDate:"2026-11-30"}])
    const expr=query.dimensionFilter.andGroup.expressions
    assert.deepEqual(expr[0].filter,{fieldName:"streamId",stringFilter:{matchType:"EXACT",value:"22"}})
    assert.deepEqual(expr[1].filter,{fieldName:"hostName",inListFilter:{values:["example.org","www.example.org"],caseSensitive:false}})
    if(query.dimensions.length){
      assert.deepEqual(query.dimensions,[{name:"eventName"}])
      assert.deepEqual(expr[2].filter.inListFilter.values,["generate_lead","purchase"])
      assert.equal(expr.length,3)
    }else if(query.metrics.length===1){
      assert.deepEqual(query.metrics,[{name:"sessions"}])
      assert.deepEqual(expr[2].filter,{fieldName:"sessionDefaultChannelGroup",inListFilter:{
        values:["Organic Social","Paid Social"],caseSensitive:true}})
      assert.equal(expr.length,3)
    }else{
      assert.equal(expr.length,2)
      assert.deepEqual(query.metrics,[{name:"sessions"},{name:"engagedSessions"}])
    }
  }
  await assert.rejects(report("token",{...stream,property:"110/1"},"2026-11-01","2026-11-30"),kind("setup"))
  await assert.rejects(report("token",stream,"2026-11-31","2026-12-01"),kind("setup"))
  assert.equal(calls.length,3)
})

test("an absent event, restricted metrics, incomplete reports and thresholds do not claim zero conversions",async t=>{
  const responses=[
    {rows:[metrics(12,0)]},{rows:[event("purchase",2)]},{rows:[metrics(0)]},
    {metadata:{subjectToThresholding:true},rows:[metrics(13,1)]},{metadata:{dataLossFromOtherRow:true},rows:[event("purchase",1)]},
    {metadata:{subjectToThresholding:true},rows:[metrics(8)]},
    {metadata:{samplingMetadatas:[{}]},rows:[metrics(13,1)]},{metadata:{schemaRestrictionResponse:{activeMetricRestrictions:[{}]}},rows:[event("purchase",0)]},
    {rowCount:2,rows:[metrics(5)]},
    {},{},{}
  ]
  mock(t,()=>Response.json(responses.shift()))
  assert.deepEqual(await stats(),{sessions:12,social:0,engaged:0,leads:null,purchases:2,partial:true})
  for(let i=0;i<3;i++)assert.deepEqual(await stats(),{sessions:null,social:null,engaged:null,leads:null,purchases:null,partial:true})
})

test("a missing social total stays unknown even when other site totals are available",async t=>{
  const responses=[{rows:[metrics(120,21)]},{rows:[event("purchase",3),event("generate_lead",4)]},{}]
  mock(t,()=>Response.json(responses.shift()))
  assert.deepEqual(await stats(),{sessions:120,social:null,engaged:21,leads:4,purchases:3,partial:true})
})
