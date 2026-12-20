import assert from "node:assert/strict"
import {createHash,randomUUID} from "node:crypto"
import {readFile,readdir} from "node:fs/promises"
import test,{type TestContext} from "node:test"
import {Pool} from "pg"
import {beginGA,chooseGA,disconnectGA,finishGA,gaReport,gaView,verifyGATag} from "../src/lib/brand/ga-link"
import {GAError} from "../src/lib/brand/ga-client"
import {shift,utcDate} from "../src/application/analytics/brand-overview"

const skip=!process.env.DATABASE_URL
const client={clientId:"test-client",clientSecret:"fake-client-secret",redirectUri:"https://app.unda.pro/cabinet/brand"}
const measurementId="G-MYTEST0001"
const settings={client,detect:async()=>[measurementId],secret:"fixture-signing-secret".repeat(3)}
const account={owner:"u",session:"session-one-private"}
const another={owner:"u",session:"session-two-private"}
const foreign={owner:"v",session:"session-other-private"}
const website="https://www.example.org/welcome"
const host="example.org"
const access="fixture-private-access",refresh="fixture-private-refresh",code="fixture-private-code"
const denied=(e:unknown)=>e instanceof GAError&&e.kind==="access"
const end=shift(utcDate(Date.now()),-1),start=shift(end,-6)
const expected={sessions:48,social:7,engaged:22,leads:4,purchases:1,partial:false}

async function fixture(t:TestContext){
  const schema="ga_test_"+randomUUID().replaceAll("-","")
  const admin=new Pool({connectionString:process.env.DATABASE_URL})
  await admin.query("CREATE SCHEMA "+schema)
  const db=new Pool({connectionString:process.env.DATABASE_URL,options:"-c search_path="+schema})
  t.after(async()=>{await db.end();await admin.query("DROP SCHEMA "+schema+" CASCADE");await admin.end()})
  const path=new URL("../db/migrations/",import.meta.url)
  for(const file of (await readdir(path)).filter(n=>n.endsWith(".sql")).sort())await db.query(await readFile(new URL(file,path),"utf8"))
  await db.query(`
    INSERT INTO auth_user(id,name,email,"emailVerified") VALUES('u','User','u@example.test',true),('v','Other','v@example.test',true);
    INSERT INTO workspaces(id,owner_user_id) VALUES('w','u'),('x','v');
    INSERT INTO brands(id,created_at,workspace_id) VALUES('a',now(),'w'),('b',now(),'w'),('c',now(),'x');
    INSERT INTO brand_profiles(brand_id,name,website,site_state) VALUES
      ('a','First','https://www.example.org/welcome','existing'),('b','Second','https://example.org','existing'),
      ('c','Other','https://example.org','existing');
    INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period)
      VALUES('o','w','studio','month',59900,'approved',now(),now()+interval '1 month','studio','month'),
            ('p','x','solo','year',249000,'approved',now(),now()+interval '1 year','solo','year');
  `)
  const counters={exchange:0,refresh:0,report:0}
  const options:{paging:boolean;alternatives?:boolean;hold?:()=>Promise<void>}={paging:false}
  const challenges=new Set<string>()
  const metrics=(...amounts:number[])=>({metricValues:amounts.map(n=>({value:String(n)}))})
  const event=(name:string,n:number)=>({...metrics(n),dimensionValues:[{value:name}]})
  const stream=(id:string,domain:string)=>({name:"properties/71/dataStreams/"+id,type:"WEB_DATA_STREAM",
    webStreamData:{defaultUri:domain,measurementId},displayName:"Stream "+id})
  t.mock.method(globalThis,"fetch",async(input:string,init:RequestInit)=>{
    const url=new URL(input)
    if(url.href==="https://oauth2.googleapis.com/token"){
      const body=init.body as URLSearchParams
      if(body.has("code")){
        assert.equal(body.get("code"),code)
        const challenge=createHash("sha256").update(body.get("code_verifier")!).digest("base64url")
        assert.ok(challenges.delete(challenge))
        counters.exchange++
        return Response.json({access_token:access,refresh_token:refresh,scope:"https://www.googleapis.com/auth/analytics.readonly"})
      }
      assert.equal(body.get("refresh_token"),refresh)
      counters.refresh++
      return Response.json({access_token:access})
    }
    assert.equal(new Headers(init.headers).get("authorization"),"Bearer "+access)
    if(url.host==="analyticsadmin.googleapis.com"&&url.pathname.endsWith("/accountSummaries")){
      if(options.paging&&!url.searchParams.has("pageToken"))return Response.json({nextPageToken:"more"})
      return Response.json({accountSummaries:[{propertySummaries:[{property:"properties/71"}]}]})
    }
    if(url.host==="analyticsadmin.googleapis.com"&&url.pathname.endsWith("/properties/71/dataStreams/2"))
      return Response.json(stream("2",website))
    if(url.host==="analyticsadmin.googleapis.com"&&url.pathname.endsWith("/properties/71/dataStreams")){
      const other=(id:string)=>({...stream(id,website),webStreamData:{defaultUri:website,measurementId:"G-ABCDEF000"+id}})
      const dataStreams=options.alternatives?[other("1"),stream("2",website),other("3"),other("4")]:[stream("1","https://example.org.other.org"),stream("2",website)]
      return Response.json({dataStreams})
    }
    assert.equal(url.href,"https://analyticsdata.googleapis.com/v1beta/properties/71:runReport")
    const q=JSON.parse(String(init.body)),filters=q.dimensionFilter.andGroup.expressions
    assert.equal(filters[0].filter.stringFilter.value,"2")
    assert.deepEqual(filters[1].filter.inListFilter.values,["example.org","www.example.org"])
    counters.report++
    await options.hold?.()
    return Response.json({rows:q.dimensions.length?[event("purchase",1),event("generate_lead",4)]:
      q.metrics.length===1?[metrics(7)]:[metrics(48,22)]})
  })
  const begin=async(brand="a")=>{
    const url=new URL(await beginGA(db,account,brand,host,settings))
    challenges.add(url.searchParams.get("code_challenge")!)
    return url.searchParams.get("state")!
  }
  const view=(brand="a")=>gaView(db,account,brand,website,true)
  const pending=async(brand="a")=>{
    const state=await begin(brand)
    const result=await finishGA(db,account,state,code,settings)
    assert.equal(result.brand,brand)
    const choice=(await view(brand)).pending!
    assert.ok(choice)
    return {...choice,box:result.box,state}
  }
  const connect=async(brand="a")=>{
    const {box,version}=await pending(brand)
    await chooseGA(db,account,brand,version,box,"0",settings)
    return (await view(brand)).link!
  }
  const report=(brand="a")=>gaReport(db,account,brand,start,end,settings)
  return {db,begin,view,pending,connect,report,counters,options}
}

test("GA4 callback belongs to one session and brand, rejects stale states and requires one explicit confirmation",{skip},async t=>{
  const {db,begin,view,pending,counters,report}=await fixture(t)
  await assert.rejects(beginGA(db,foreign,"a",host,settings),denied)
  await assert.rejects(beginGA(db,account,"a","other.org",settings),denied)
  await assert.rejects(beginGA(db,{...account,session:""},"a",host,settings),denied)
  const stale=await begin(),state=await begin()
  for(const [viewer,s] of [[account,stale],[foreign,state],[another,state]] as const)
    await assert.rejects(finishGA(db,viewer,s,code,settings),denied)
  assert.equal(counters.exchange,0)
  assert.deepEqual(await finishGA(db,account,state,"",settings),{brand:"a",box:""})
  await assert.rejects(finishGA(db,account,state,code,settings),denied)
  const expired=await begin()
  await db.query("UPDATE ga_intents SET expires_at=now()")
  await assert.rejects(finishGA(db,account,expired,code,settings),denied)
  const a=await pending()
  assert.equal(counters.exchange,1)
  await assert.rejects(finishGA(db,account,a.state,code,settings),denied)
  assert.equal(counters.exchange,1)
  assert.deepEqual(a.choices,[{property:"71",stream:"2",host,name:"Stream 2",measurementId,tagMatch:"exact"}])
  assert.equal((await gaView(db,account,"a",website,false)).pending,null)
  assert.equal((await gaView(db,another,"a",website,true)).pending,null)
  assert.equal((await gaView(db,foreign,"a",website,true)).pending,null)
  assert.equal((await view()).link,null)
  await assert.rejects(report(),denied)
  const intent=JSON.stringify((await db.query("SELECT * FROM ga_intents")).rows)
  for(const raw of [a.state,account.session,code,access,refresh,a.box])assert.equal(intent.includes(raw),false)
  assert.equal(a.box.includes(refresh),false)
  const b=await pending("b")
  const select=(choice:string,box=a.box,user=account,brand="a")=>chooseGA(db,user,brand,a.version,box,choice,settings)
  for(const wrong of ["","-1","1","2","71","more"])await assert.rejects(select(wrong),denied)
  await assert.rejects(select("0",b.box),denied)
  await assert.rejects(select("0",a.box,another),denied)
  await assert.rejects(select("0",a.box,foreign),denied)
  await assert.rejects(select("0",a.box,account,"b"),denied)
  const results=await Promise.allSettled([select("0"),select("0")])
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1)
  assert.ok(results.some(r=>r.status==="rejected"&&denied(r.reason)))
  await assert.rejects(select("0"),denied)
  const linked=await view()
  assert.equal(linked.pending,null)
  assert.equal(linked.link!.stream,"2")
  assert.equal("token_box" in linked.link!,false)
  assert.equal((await gaView(db,foreign,"a",website,true)).link,null)
  const saved=(await db.query("SELECT * FROM ga_connections")).rows
  assert.equal(saved.length,1)
  assert.notEqual(saved[0].token_box,a.box)
  for(const raw of [a.state,account.session,code,refresh,access])assert.equal(JSON.stringify(saved).includes(raw),false)
  assert.equal(counters.report,0)
})

test("GA4 property paging replaces the choice version, and consent can be discarded",{skip},async t=>{
  const {db,pending,view,options}=await fixture(t)
  options.paging=true
  const before=await pending()
  assert.deepEqual(before.choices,[])
  assert.equal(before.more,true)
  await chooseGA(db,account,"a",before.version,before.box,"more",settings)
  const next=(await view()).pending!
  assert.notEqual(next.version,before.version)
  assert.equal(next.more,false)
  assert.equal(next.choices.length,1)
  await assert.rejects(chooseGA(db,account,"a",before.version,before.box,"0",settings),denied)
  await chooseGA(db,account,"a",next.version,before.box,"cancel",settings)
  assert.deepEqual(await view(),{link:null,pending:null})
  await assert.rejects(chooseGA(db,account,"a",next.version,before.box,"0",settings),denied)
})

test("GA4 requires an active paid plan at every step, including after consent. Owners can always disconnect",{skip},async t=>{
  const {db,begin,connect,pending,view,report,counters}=await fixture(t)
  const connected=await connect()
  const other=await pending("b")
  const state=await begin("a")
  const before={...counters}
  await db.query("UPDATE sandbox_checkouts SET demo_refund_at=now() WHERE id='o'")
  await assert.rejects(finishGA(db,account,state,code,settings),denied)
  await assert.rejects(chooseGA(db,account,"b",other.version,other.box,"0",settings),denied)
  await assert.rejects(verifyGATag(db,account,"a",connected.link,settings),denied)
  await assert.rejects(report(),denied)
  await db.query("UPDATE sandbox_checkouts SET demo_refund_at=NULL,access_plan=NULL WHERE id='o'")
  await assert.rejects(begin(),denied)
  await db.query("UPDATE sandbox_checkouts SET access_plan='studio',cycle_start=now()+interval '1 day' WHERE id='o'")
  await assert.rejects(begin(),denied)
  await db.query("DELETE FROM sandbox_checkouts WHERE id='o'")
  await assert.rejects(begin(),denied)
  await assert.rejects(report(),denied)
  await assert.rejects(disconnectGA(db,foreign,"a",connected.link),denied)
  await disconnectGA(db,account,"a",connected.link)
  assert.equal((await view()).link,null)
  assert.deepEqual(counters,before)
})

test("GA4 reports reuse only authorized totals, reject swapped tokens and discard work on disconnect",{skip},async t=>{
  const {db,view,connect,report,counters,pending,options}=await fixture(t)
  const link=await connect()
  await connect("b")
  await db.query("UPDATE ga_connections SET token_box=(SELECT token_box FROM ga_connections WHERE brand_id='a') WHERE brand_id='b'")
  await assert.rejects(report("b"),denied)
  await assert.rejects(gaReport(db,foreign,"a",start,end,settings),denied)
  await assert.rejects(gaReport(db,account,"a",start,shift(end,1),settings),denied)
  assert.equal(counters.refresh,0)
  assert.deepEqual(await Promise.all([report(),report()]),[expected,expected])
  assert.deepEqual(await report(),expected)
  assert.equal(counters.refresh,1)
  assert.equal(counters.report,3)
  await db.query("UPDATE sandbox_checkouts SET cycle_end=now() WHERE id='o'")
  await assert.rejects(report(),denied)
  await assert.rejects(beginGA(db,account,"a",host,settings),denied)
  assert.equal(counters.report,3)
  await db.query("UPDATE sandbox_checkouts SET cycle_end=now()+interval '1 month' WHERE id='o'")
  await assert.rejects(disconnectGA(db,foreign,"a",link.link),denied)
  await assert.rejects(disconnectGA(db,account,"b",link.link),denied)
  const choice=await pending()
  let notify!:()=>void,release!:()=>void
  const ready=new Promise<void>(resolve=>{notify=resolve})
  const hold=new Promise<void>(resolve=>{release=resolve})
  options.hold=()=>{notify();return hold}
  const loading=gaReport(db,account,"a",shift(start,-1),end,settings)
  await Promise.race([ready,loading])
  try{
    await disconnectGA(db,another,"a",link.link)
  }finally{release()}
  await assert.rejects(loading,denied)
  await assert.rejects(report(),denied)
  await assert.rejects(chooseGA(db,account,"a",choice.version,choice.box,"0",settings),denied)
  assert.deepEqual(await view(),{link:null,pending:null})
  assert.equal(counters.report,6)
})

test("GA4 site changes and archival invalidate both the saved link and authorizations in flight",{skip},async t=>{
  const {db,view,connect,report,counters,pending}=await fixture(t)
  await connect()
  await report()
  const choice=await pending()
  await db.query("UPDATE brand_profiles SET website='https://elsewhere.org' WHERE brand_id='a'")
  assert.deepEqual(await view(),{link:null,pending:null})
  await assert.rejects(chooseGA(db,account,"a",choice.version,choice.box,"0",settings),denied)
  await assert.rejects(report(),denied)
  await db.query("UPDATE brand_profiles SET website=$1 WHERE brand_id='a'",[website])
  await assert.rejects(report(),denied)
  assert.equal(counters.report,3)
  await connect()
  await report()
  assert.equal(counters.report,6)
  await db.query("UPDATE brand_profiles SET archived=true WHERE brand_id='a'")
  assert.deepEqual(await view(),{link:null,pending:null})
  await assert.rejects(report(),denied)
})

test("verified links can recheck their tag without changing ownership or requesting reports",{skip},async t=>{
  const {db,connect,view,counters}=await fixture(t)
  const saved=await connect()
  let target=""
  const verify=(ids:string[])=>verifyGATag(db,account,"a",saved.link,{...settings,detect:async origin=>{target=origin;return ids}})
  assert.deepEqual(await verify([measurementId]),{measurementId,tagMatch:"exact"})
  assert.equal(target,"https://www.example.org")
  assert.equal((await verify(["G-OTHER99999"])).tagMatch,"different")
  assert.equal((await verify([])).tagMatch,"unknown")
  assert.equal((await verify([measurementId,"G-OTHER99999"])).tagMatch,"multiple")
  assert.deepEqual((await view()).link,saved)
  assert.equal(counters.report,0)
  const before=counters.refresh
  await assert.rejects(verifyGATag(db,foreign,"a",saved.link,settings),denied)
  await assert.rejects(verifyGATag(db,account,"b",saved.link,settings),denied)
  await assert.rejects(verifyGATag(db,account,"a",randomUUID(),settings),denied)
  assert.equal(counters.refresh,before)
  await assert.rejects(verifyGATag(db,account,"a",saved.link,{...settings,detect:async()=>{
    await disconnectGA(db,account,"a",saved.link)
    return [measurementId]
  }}),denied)
  assert.equal((await view()).link,null)
})

test("when the homepage cannot be inspected the user can still select the authorized stream",{skip},async t=>{
  const {db,begin,view}=await fixture(t)
  const result=await finishGA(db,account,await begin(),code,{...settings,detect:async()=>{throw Error("timeout")}})
  const pending=(await view()).pending!
  assert.equal(pending.choices[0]!.tagMatch,"unknown")
  assert.equal((await view()).link,null)
  await chooseGA(db,account,"a",pending.version,result.box,"0",settings)
  assert.equal((await view()).link?.stream,"2")
})

test("four streams share a domain and only explicit confirmation of the recommended index grants reports",{skip},async t=>{
  const {db,pending,view,options,report,counters}=await fixture(t)
  options.alternatives=true
  const {choices,box,version}=await pending()
  assert.deepEqual(choices.map(s=>s.tagMatch),["different","exact","different","different"])
  assert.equal((await view()).link,null)
  assert.equal(counters.report,0)
  await assert.rejects(chooseGA(db,account,"a",version,box,measurementId,settings),denied)
  await chooseGA(db,account,"a",version,box,"1",settings)
  assert.equal((await view()).link?.stream,"2")
  assert.deepEqual(await report(),expected)
})
