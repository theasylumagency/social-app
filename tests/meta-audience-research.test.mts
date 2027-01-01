import assert from "node:assert/strict"
import { createHmac } from "node:crypto"
import test from "node:test"
import { researchMetaAudiences, validAudiencePlan, type AudiencePlan } from "../src/infrastructure/meta/audience-research"
import { MetaGraphError } from "../src/infrastructure/meta/graph"

const config = { version: "v27.0", appSecret: "fixture-secret" }
const token = "fixture-token"
const account = "9007199254740993"
const proof = createHmac("sha256", config.appSecret).update(token).digest("hex")
const any = (...terms: string[]) => ({mode:"any" as const,terms})
const all = (...terms: string[]) => ({mode:"all" as const,terms})
const broad = {mode:"broad" as const, terms:[]}
const plan = (...groups: AudiencePlan["groups"]) => ({country:"GE",groups})
const interest = (name: string, id = "991") => ({ id, name, type: "interests" })
const bounds = (lower: number, upper: number) => ({
  estimate_ready:true,estimate_mau_lower_bound:lower,estimate_mau_upper_bound:upper,
})
const one = plan(any("Tractor"))
const forbidden = /fixture-|9007199254740993|unexpected|access_token|paging|bodyText/
function mock(handler: (url: URL) => unknown) {
  const calls: Request[] = []
  const fetchImpl: typeof fetch = async (url, options) => {
    const request = new Request(url, options)
    calls.push(request)
    const result = handler(new URL(request.url))
    return result instanceof Response ? result : Response.json(result)
  }
  return {
    calls, fetchImpl,
    run: (p: AudiencePlan = one, signal = AbortSignal.timeout(5000)) =>
      researchMetaAudiences(config, token, account, p, signal, fetchImpl),
  }
}

test("only ISO country and public search labels can enter bounded plans",async()=>{
  for (const term of ["მებაღეობა","Two-wheel tractor","Agricultural machinery (agriculture)","Arts & crafts","L'art de vivre"])
    assert.equal(validAudiencePlan(plan(any(term))),true)
  const fake=mock(()=>null)
  for(const p of [
    null,{},[],plan(),plan(...Array(7).fill(broad)),{...one,country:"ZZ"},{...one,country:"ge"},
    {...one,accountId:"991"},{...one,custom_audiences:[]},plan({...broad,terms:["tractor"]}),plan(all()),
    plan(any("Tractor","TRACTOR")),plan(any("Farm", " FARM ")), plan(any(...Array(11).fill("Garden"))),
    plan(any("tractor","garden","cultivator","farm","field","crop"),all("house","plants","fruits","tiller","trees")),
    {country:"GE",groups:[{mode:"any",terms:["Tractor"],pixel_id:"8"}]},
    {country:"GE",groups:[{mode:"like",terms:["Tractor"]}]},
    {country:"GE",groups:[{mode:"any",terms:Array(1)}]},
    ...["","\n","a".repeat(65),"http://foo","my.site","@customer","test@example.test","99988877","12-34-56",
      "MQ177-4","7 tractor","name\u200Dhere","<b>farm</b>","API key","Bearer whatever","a\nb",token].map(t=>plan(any(t))),
  ]){
    assert.equal(validAudiencePlan(p),false, JSON.stringify(p))
    await assert.rejects(fake.run(p as AudiencePlan),MetaGraphError)
  }
  for(const [options, credential, key] of [[{...config,version:"v27.0/../../me"},token,account],
    [{...config,appSecret:""},token,account],[config,token+"\n",account],[config,token,"act_234"],
    [config,token,"99?fields=id"],[config,token,"0"]] as const)
    await assert.rejects(researchMetaAudiences(options,credential,key,one,AbortSignal.timeout(3000),fake.fetchImpl),MetaGraphError)
  assert.equal(fake.calls.length,0)
})

test("RODO estimates are pinned GETs, grouped by exact interest IDs, with no placement or publication",async()=>{
  const ag = interest("Agricultural machinery (agriculture)","9007199254740997")
  const tractor = interest("Tractor (vehicles)","9007199254740998")
  const fake=mock(url=>{
    if(url.pathname.endsWith("/targetingsearch")){
      const term=url.searchParams.get("q")
      return {data:term==="Agricultural machinery"?[ag]:[{...tractor,type:"work_employers"},tractor]}
    }
    return {data:[{...bounds(400000,470600),daily_outcomes_curve:[token],budget:8888}]}
  })
  const result=await fake.run(plan(broad,any("Agricultural machinery","Tractor"),all("tractor","Agricultural machinery"),
    any("TRACTOR","agricultural machinery")))
  assert.equal(result.source,"Meta")
  assert.equal(result.metric,"monthly_active_people")
  assert.equal(result.ageMin,18)
  assert.equal(result.country,"GE")
  assert.equal(result.placement,"unspecified")
  assert.equal(result.advantageAudienceRequested,false)
  assert.ok(Number.isFinite(Date.parse(result.checkedAt)))
  assert.deepEqual(result.searches,[
    {term:"Agricultural machinery",status:"matched",interests:[ag.name]},
    {term:"Tractor",status:"matched",interests:[tractor.name]},
  ])
  assert.deepEqual(result.estimates.map(({status,lower,upper})=>[status,lower,upper]),Array(4).fill(["ready",400000,470600]))
  assert.doesNotMatch(JSON.stringify(result),forbidden)
  for(const value of [ag.id,tractor.id,proof,"budget","daily_outcomes_curve"])assert.ok(!JSON.stringify(result).includes(value))
  assert.equal(fake.calls.length,5) // 2 labels, then broad, OR and AND. The final OR reuses exactly the same spec.
  const common={geo_locations:{countries:["GE"]},age_min:18,age_max:65,targeting_automation:{advantage_audience:0}}
  const expected=[common,{...common,flexible_spec:[{interests:[{id:ag.id},{id:tractor.id}]}]},
    {...common,flexible_spec:[{interests:[{id:ag.id}]},{interests:[{id:tractor.id}]}]}]
  for(const [i,req] of fake.calls.entries()){
    const url=new URL(req.url)
    assert.equal(url.origin+url.pathname,"https://graph.facebook.com/v27.0/act_"+account+(i<2?"/targetingsearch":"/delivery_estimate"))
    assert.equal(req.method,"GET")
    assert.equal(req.redirect,"manual")
    assert.equal(req.cache,"no-store")
    assert.equal(req.credentials,"omit")
    assert.equal(req.body,null)
    assert.equal(req.headers.get("authorization"),"Bearer "+token)
    assert.doesNotMatch(req.url,/fixture-|access_token|custom_audiences/)
    assert.equal(url.searchParams.get("appsecret_proof"),proof)
    if(i<2){
      assert.equal(url.searchParams.get("whitelisted_types"),'["interests"]')
      assert.equal(url.searchParams.get("countries"),'["GE"]')
    }else{
      assert.equal(url.searchParams.get("optimization_goal"),"REACH")
      assert.deepEqual(JSON.parse(url.searchParams.get("targeting_spec")!),expected[i-2])
    }
  }
})

test("a missing, ambiguous or non-interest label cannot broaden or silently narrow an estimate",async()=>{
  const fake=mock(url=>{
    switch(url.searchParams.get("q")){
      case "Tractor":return {data:[interest("Tractor (vehicles)")]}
      case "Farming":return {data:[{...interest("Farming"),type:"work_employers"},{...interest("Farming"),type:"work_positions"}]}
      case "Farm":return {data:[interest("Farm (agriculture)"),interest("Farm (game)","23")]}
      case "Agricultural equipment":return {data:[interest("Agricultural machinery (agriculture)")]}
      default:return {data:[]}
    }
  })
  const evidence=await fake.run(plan(any("Tractor","Farming"),all("Farm","Tractor"),any("Agricultural equipment"),any("Cultivator")))
  assert.deepEqual(evidence.searches.map(s=>s.status),["matched","not_found","ambiguous","ambiguous","not_found"])
  assert.equal(fake.calls.length,5)
  assert.ok(evidence.estimates.every(row=>row.status==="unresolved"&&!Object.hasOwn(row,"lower")))
  const duplicate=mock(url=>({data:[interest(url.searchParams.get("q")!)]}))
  const aliases=await duplicate.run(plan(all("Tractor","Agricultural machinery")))
  assert.equal(aliases.estimates[0]?.status,"unresolved")
  assert.equal(duplicate.calls.length,2)
})

test("invalid results, stale or conflicting labels, truncation and redirects never become empty searches",async()=>{
  const row=interest("Tractor")
  for(const response of [
    {}, {data:[{id:"123",name:"Tractor"}]}, {data:[{...row,id:9007199254740992}]},
    {data:[{...row,valid:false}]},{data:[row,interest("Other")]},{data:[interest(token)]},
    {data:[interest(config.appSecret)]},{data:[interest(proof)]},{data:[interest("https://unexpected.com")]},
    {data:[row],paging:{next:"https://unexpected.com/?access_token="+token}},
    {data:Array(101).fill(row)},{data:[],extra:"x".repeat(131072)},
    new Response("{}",{headers:{"content-length":"999999"}}),new Response(token,{status:502}),
    new Response("bodyText"+token),Response.redirect("https://unexpected.com"),
  ]){
    const fake=mock(()=>response)
    const e=await fake.run()
    assert.equal(e.searches[0]?.status,"unavailable")
    assert.equal(e.estimates[0]?.status,"unavailable")
    assert.equal(fake.calls.length,1)
    assert.doesNotMatch(JSON.stringify(e),forbidden)
  }
})

test("pending and malformed MAU ranges do not imply zero or an audience estimate",async()=>{
  for(const rows of [[],[{}],[{...bounds(0,0),estimate_ready:false}],[bounds(11,10)],[bounds(-1,3)],
      [bounds(0.4,1)],[{...bounds(2,3),estimate_mau_upper_bound:"3"}],[bounds(0,Number.MAX_SAFE_INTEGER+1)],
      [bounds(1,2),bounds(3,4)]]){
    const e=await mock(()=>({data:rows})).run(plan(broad))
    assert.deepEqual(e.estimates,[{...broad,status:"unavailable"}])
  }
  const verified=await mock(()=>({data:[bounds(0,0)]})).run(plan(broad))
  assert.deepEqual(verified.estimates,[{...broad,status:"ready",lower:0,upper:0}])
})

test("revoked, denied, unavailable and timed-out reads return finite states and no secrets",async()=>{
  for(const [code,expected] of [[190,"expired"],[102,"expired"],[10,"denied"],[200,"denied"],[100,"unavailable"]] as const){
    const fake=mock(()=>Response.json({error:{code,message:token}},{status:400}))
    const e=await fake.run(plan(any("Tractor"),broad))
    assert.equal(e.searches[0]?.status,expected)
    assert.ok(e.estimates.every(r=>r.status===expected))
    assert.equal(fake.calls.length,expected==="unavailable"?2:1)
    assert.doesNotMatch(JSON.stringify(e),forbidden)
  }
  const outage=mock(()=>{throw new Error(token)})
  const e=await outage.run()
  assert.equal(e.searches[0]?.status,"unavailable")
  assert.doesNotMatch(JSON.stringify(e),forbidden)
  const aborted=mock(()=>null)
  const cancelled=await aborted.run(one,AbortSignal.abort(new Error(token)))
  assert.equal(aborted.calls.length,0)
  assert.equal(cancelled.searches[0]?.status,"unavailable")
  const control=new AbortController()
  const late=mock(()=>{control.abort();return {data:[bounds(2,3)]}})
  assert.deepEqual((await late.run(plan(broad),control.signal)).estimates,[{...broad,status:"unavailable"}])
})
