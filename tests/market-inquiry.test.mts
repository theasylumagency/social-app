import assert from "node:assert/strict"
import test from "node:test"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import { inquireMarket, type MarketAnswer } from "../src/blueprints/social/strategy/market-inquiry"
import { createBrandReasoner, type BrandModelCall, type BrandModelRun } from "../src/infrastructure/models/brand-reasoning"
import { contextAudience } from "../src/infrastructure/models/team-context"

const question = "რა გზებით შეუძლია მყიდველს ნაწილის თავსებადობის შემოწმება?"
const asOf = "2027-01-01"
const source = {url:"https://shop.example/part?id=3",observation:"გვერდზე მითითებულია თავსებადი მოდელი."}
const answer: MarketAnswer = {
  status:"evidence",sources:[source],assessment:"ამ გამყიდველთან შესაძლებელია მოდელის შედარება.",
  limits:"ერთი მაღაზიის მაგალითი ვერ გვიჩვენებს, როგორ იქცევა მყიდველი.",
}

async function inquiry() {
  const calls: BrandModelCall[] = []
  await inquireMarket(async <T,>(call: BrandModelCall) => {
    calls.push(call)
    return answer as T
  }, "  "+question+"  ", asOf)
  assert.equal(calls.length,1)
  return calls[0]!
}

test("a public inquiry gets an independent brief without cached private context or director powers", async () => {
  const call = await inquiry()
  assert.equal(call.step,"market_inquiry")
  assert.equal(call.version,"market-inquiry-v1")
  assert.deepEqual(call.input,{question,asOf})
  assert.deepEqual(call.search,{maxCalls:5,country:"GE"})
  assert.equal(contextAudience(call),undefined)
  assert.match(call.prompt,/reject the premise/)
  assert.match(call.prompt,/contrary evidence/)
  assert.deepEqual(validateSchema(answer,call.schema),[])
  assert.deepEqual(validateSchema({...answer,status:"inconclusive",sources:[]},call.schema),[])
  for (const change of [{status:"unavailable"},{sources:[{url:source.url}]},{marketKey:"m1"},{approved:true}])
    assert.ok(validateSchema({...answer,...change},call.schema).length)
})

test("sensitive questions and extra text in a date never reach the public inquiry", async () => {
  let calls = 0
  for (const [line,date] of [
    ["  ",asOf],["name@example.org",asOf],["https://public.example/?token=secret",asOf],
    ["დარეკეთ 555 12 34 56",asOf],[question,asOf+" private"],[question,"2027-02-30"],
  ] as const) {
    await assert.rejects(inquireMarket(async () => { calls++; throw Error("Unexpected search") },line,date),/MODEL_CONTRACT/)
  }
  assert.equal(calls,0)
})

test("traced public observations survive tracking aliases and an inconclusive assessment stays open",async () => {
  const {ground} = await inquiry()
  for (const status of ["evidence","inconclusive"]) {
    const alias = {...source,url:source.url+"&utm_source=example#top"}
    assert.deepEqual(ground!({...answer,status,sources:[alias,source]},[source.url+"&gclid=ad"]),{...answer,status})
  }
})

test("unvisited or unsafe pages cannot supply conclusions even when one other source survives",async () => {
  const {ground} = await inquiry()
  for (const url of ["https://shop.example/part?id=4","https://staff.local/a","http://127.0.0.1/","https://private.internal/",
    "https://a:b@shop.example/","https://shop.example/?access_token=hidden","file:///note","invalid"]) {
    const sources = [source,{url,observation:"unsupported"}]
    const visited = url.endsWith("id=4") ? [source.url] : [source.url,url]
    const got = ground!({...answer,sources},visited) as MarketAnswer
    assert.deepEqual(got.sources,[source])
    assert.equal(got.status,"inconclusive")
    assert.equal(got.assessment,"")
    assert.notEqual(got.limits,answer.limits)
  }
  for (const draft of [{...answer,sources:[]},{...answer,sources:[{...source,observation:"a@example.org"}]}]) {
    const got = ground!(draft,[source.url]) as MarketAnswer
    assert.equal(got.status,"inconclusive")
    assert.equal(got.assessment,"")
    assert.deepEqual(got.sources,[])
  }
})

test("separate questions use separate search traces and record actual search usage",async () => {
  const runs: BrandModelRun[] = []
  const reason = createBrandReasoner(async run=>{runs.push(run)}, {apiKey:"fixture",singleAttempt:true,
    teamContext:async()=>assert.fail("Private context requested"),fetch:async(_url,init)=>{
      const req = JSON.parse(String(init!.body))
      assert.equal(req.max_tool_calls,5)
      assert.deepEqual(req.tools.map((t:{type:string})=>t.type),["web_search"])
      assert.equal(req.tools[0].user_location.country,"GE")
      const url = runs.length ? "https://another.example/" : source.url
      return Response.json({status:"completed",output:[
        {type:"web_search_call",action:{type:"search",sources:[{url}]}},
        {type:"message",content:[{type:"output_text",text:JSON.stringify(answer)}]},
      ]})
    }})
  assert.deepEqual(await inquireMarket(reason,question,asOf),answer)
  const next = await inquireMarket(reason,"რამ შეიძლება შეცვალოს მყიდველის არჩევანი?",asOf+"T00:00:00Z")
  assert.equal(next.status,"inconclusive")
  assert.deepEqual(next.sources,[])
  assert.notEqual(runs[0]?.inputHash,runs[1]?.inputHash)
  assert.deepEqual(runs.map(r=>r.usage),[{web_search_calls:1},{web_search_calls:1}])
})

test("a technical failure is never treated as missing market evidence",async () => {
  for (const failure of [Error("MODEL_HTTP_503"),Error("MODEL_LOST_LEASE"),Error("ledger")])
    await assert.rejects(inquireMarket(async()=>{throw failure},question,asOf),error=>error===failure)
})
