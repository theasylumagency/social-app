import assert from "node:assert/strict"
import test from "node:test"
import { currentMarket } from "../src/application/brand-discovery/study-reuse"
import { compareMarkets, verifiedPeers, type MarketReview } from "../src/blueprints/social/brand-discovery/markets"
import { ownerHint } from "../src/blueprints/social/brand-discovery/market-position"
import { emptyDiscovery, type DiscoverySession } from "../src/blueprints/social/brand-discovery/model"
import { sourcePresentation } from "../src/blueprints/social/brand-discovery/presentation"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import { groundMarket, MARKET_SCHEMA, type StudyCompetitor } from "../src/blueprints/social/study/model"
import { materialDocument } from "../src/lib/brand/materials"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { understanding } from "./brand-discovery-fixture"

const at = "2027-01-01T09:00:00Z", website = "https://workshop.example/"
const study = () => ({ ...emptyDiscovery({ website, notes: "", language: "ka" }), understanding })
const listing = (channel: string, brand: string) => ({
  name: "One Company", url: "https://" + channel + "/product", offer: "Model A", price: "100 GEL",
  contrast: "Collection at showroom",
  identity: { channel, brand, company: "One Company", companyUrl: "https://" + channel + "/about", companyRole: "owner" as const },
  position: { audience: "Gardener", appeal: "Ease of use", acquisition: null },
})
const a = listing("garden.example", "Garden"), b = listing("tools.example", "Tools")
const visited = [a.url, b.url, a.identity.companyUrl, b.identity.companyUrl]
const link = { first: "local1", second: "local2", assessment: "distinct" as const, reason: "Different routes", nextCheck: "Ask what was considered" }
const draft = { local: [a, b], international: [], comparisons: [link] }

test("one company, two sites and a common product can have distinct, overlapping or unresolved roles", () => {
  for (const assessment of ["distinct", "overlapping", "unclear"] as const) {
    const rows = { ...draft, comparisons: [{...link, assessment}] }
    assert.deepEqual(verifiedPeers(rows, visited, website), rows)
  }
})

test("the same offer with tracking is redundant, different packages on one listing survive", () => {
  const alias = { ...a, name: "Alias", url: a.url + "?utm_source=shop#sales" }
  const bundle = { ...a, offer: "Model A + trailer" }
  const result = verifiedPeers({local:[a, alias, bundle, b], international:[a]}, visited, website)
  assert.deepEqual(result, {local:[a, bundle, b], international:[]})
})

test("keep the offer when evidence of ownership is missing, belongs to another site or is private", () => {
  for (const companyUrl of [null, b.identity.companyUrl, "https://garden.example/unknown", a.identity.companyUrl + "?token=1"]) {
    const row = { ...a, identity: {...a.identity, companyUrl} }
    const result = verifiedPeers({local:[row], international:[]}, visited, website)
    assert.deepEqual(result.local[0]?.identity, { ...a.identity, company: null, companyUrl: null, companyRole:"unknown" })
  }
  const seller = { ...a, identity: {...a.identity, companyRole:"supplier" as const} }
  assert.equal(verifiedPeers({local:[seller],international:[]}, visited, website).local[0]?.identity?.companyRole, "supplier")
})

test("no orphan links after filtering, duplicate comparisons or cross-market substitution", () => {
  const absent = { ...a, url: a.url + "/absent" }
  const extra = listing("foreign.example", "Other")
  const own = {...b, url:website}
  const rows = verifiedPeers({local:[absent,a,b,own],international:[extra],comparisons:[
    link, {...link,first:"local2",second:"local3"}, {...link,first:"local3"},
    {...link,first:"local2"}, {...link,first:"international1"},
  ]}, [...visited, website, extra.url], website)
  assert.deepEqual(rows.local, [a,b])
  assert.equal(rows.international.length, 1)
  assert.deepEqual(rows.comparisons, [link])
})

test("free research also retains buyer options and requires the specific listing", () => {
  const free = (row: typeof a): StudyCompetitor => ({
    name: row.name, url: row.url, offer: row.offer, price: row.price, contrast: row.contrast, identity: row.identity,
  })
  const rows = { competitors:[free(a),free(b),{...free(a),url:a.url+"/invented"}],social:[],patterns:[] }
  assert.deepEqual(validateSchema(rows, MARKET_SCHEMA), [])
  assert.deepEqual(groundMarket(rows, visited, website).competitors, [free(a), free(b)])
})

test("owner hint is not a verified competitor, never copied from previous text or used as proof", async () => {
  for (const value of [{}, 5, "\n ", "a\nb", "a".repeat(501)]) assert.equal(ownerHint(value), "")
  const reason: BrandReasoner = async <T,>(call: BrandModelCall) => {
    assert.equal(call.version, "paid-markets-v5")
    assert.deepEqual(call.search, {maxCalls:10,country:"GE"})
    assert.equal((call.input as { ownerComparisons:string }).ownerComparisons, "ტან ტანი")
    assert.deepEqual((call.input as {previousLeads:unknown[]}).previousLeads, [{name:a.name,url:a.url}])
    const mapped = { ...draft, markets:[{
      key:"m1", name:"Repair", need:"Reuse a bag", offers:["o1"], supports:[], affects:[], plannedDepth:"comparison",
      factors:{commercial:null, strategic:null, potential:null, timing:null, errorRisk:null},
      why:"Repair or replace", nextCheck:"Compare quotes", evidence:["local1","local2"],
    }], investigations:[], initiative:null }
    assert.deepEqual(validateSchema(mapped, call.schema), [])
    assert.ok(validateSchema({...mapped,initiative:undefined}, call.schema).length)
    assert.ok(validateSchema({...mapped,initiative:{question:"What matters?"}}, call.schema).length)
    const initiative={question:"Would rental solve both needs?",stakes:"Choice of repair or replacement",alternative:"Hire instead"}
    assert.deepEqual(validateSchema({...mapped,initiative},call.schema),[])
    for(const key of Object.keys(initiative)) {
      assert.ok(validateSchema({...mapped,initiative:{...initiative,[key]:"a".repeat(301)}},call.schema).length)
    }
    assert.ok(validateSchema({...mapped,initiative:{...initiative,approved:true}},call.schema).length)
    const alternate = call.ground!({...mapped,initiative},visited) as MarketReview
    assert.deepEqual(alternate.initiative,initiative)
    assert.ok(validateSchema({...mapped,local:[{...a,identity:null}]}, call.schema).length)
    const grounded = call.ground!(mapped, [])
    assert.deepEqual(call.validate!(grounded), [])
    return grounded as T
  }
  const out = await compareMarkets(study(),reason,[a],at,"  ტან ტანი  ")
  assert.equal(out.markets?.[0]?.coverage, "unverified")
  assert.deepEqual(out.markets?.[0]?.evidence, [])
  assert.deepEqual({...out,markets:undefined}, {checkedAt:at, local:[], international:[], comparisons:[],markets:undefined,initiative:null})
})

test("optional research can challenge the brief without carrying private notes, contacts or links", async () => {
  const p=study()
  p.input.notes="The workshop closes on Wednesday."
  const idea={question:"Should we investigate access?",stakes:"A service might be unavailable",alternative:"Try delivery"}
  const reason: BrandReasoner = async <T,>(call: BrandModelCall) => {
    assert.ok(!JSON.stringify(call.input).includes(p.input.notes))
    const clean=call.ground!({...draft,initiative:idea},visited) as MarketReview
    assert.deepEqual(clean.initiative,idea)
    for(const value of [p.input.notes,"https://private.example/", "person@example.org","+995 555 123456"]) {
      const unsafe=call.ground!({...draft,initiative:{...idea,stakes:value}},visited) as MarketReview
      assert.equal(unsafe.initiative,null)
      assert.deepEqual(unsafe.local,[a,b])
    }
    return clean as T
  }
  const review=await compareMarkets(p,reason,[],at)
  assert.deepEqual(review.initiative,idea)
})

test("same-day reuse respects a normalized owner hint, and a name alone reaches the paid researcher", async () => {
  const session: DiscoverySession = {id:"id",ownerId:"owner",brandId:"brand",revision:1,step:"audiences",
    status:"running",error:null,updatedAt:at,leaseUntil:null,payload:study()}
  const p = session.payload, hints:string[] = []
  const reason: BrandReasoner = async <T,>(call: BrandModelCall) => {
    const input = call.input as {ownerComparisons:string;previousLeads:unknown[]}
    assert.deepEqual(input.previousLeads, [])
    hints.push(input.ownerComparisons)
    return draft as T
  }
  const market = await currentMarket(session,p,reason,[],at,"Garden")
  p.researchMemo!.previous = {market,reports:[]}
  assert.equal(await currentMarket(session,p,reason,[],at," Garden "), market)
  await currentMarket(session,p,reason,[],at,"Tools")
  assert.deepEqual(hints, ["Garden", "Tools"])
})

test("a supplier is not presented as the site owner, and company sources do not add competitors", () => {
  const supplier = {...b, identity:{...b.identity,companyRole:"supplier" as const}}
  const marketReview: MarketReview = {...draft, checkedAt:at,local:[a,supplier]}
  const payload = {...study(),marketReview}
  const doc = sourcePresentation(payload,1,at)
  assert.equal(doc.blocks.find(s=>s.kind==="comparison")?.rows.length,2)
  assert.equal(doc.sources.filter(s=>s.kind==="company").length,2)
  assert.match(doc.sources.find(s=>s.key==="local2Company")!.statement,/მიმწოდებელი/)
  assert.ok(doc.blocks.some(s=>s.basis==="hypothesis" && s.text.includes(link.reason)))
  const text = materialDocument({name:"Name",notes:"",website,created:at,observed:null,site:null,originals:[],
    correction:null,study:{revision:1,at,status:"ready",payload}})
  for (const part of [a.identity.companyUrl,b.identity.channel,"მიმწოდებელი",link.nextCheck]) assert.ok(text.includes(part))
})

test("a shared brand name or product label cannot erase different storefronts on one platform", () => {
  const sibling = {...b, url:a.url, identity:{...b.identity,companyUrl:a.identity.companyUrl}}
  const rows = verifiedPeers({...draft,local:[a,sibling]},visited,website)
  assert.equal(rows.local.length,2)
  assert.equal(rows.comparisons?.length,1)
})

test("an unsafe proof URL cannot establish ownership or appear as a source", () => {
  const unsafe = a.identity.companyUrl + "?access_token=invalid"
  const x = {...a,identity:{...a.identity,companyUrl:unsafe}}
  const rows = verifiedPeers({...draft,local:[x,b]},[...visited,unsafe],website)
  const doc = sourcePresentation({...study(),marketReview:{...rows,checkedAt:at}},1,at)
  assert.ok(!JSON.stringify(doc).includes("access_token"))
  assert.equal(doc.sources.filter(x=>x.kind==="company").length,1)
  assert.equal(doc.blocks.find(x=>x.kind==="comparison")?.rows.length,2)
})
