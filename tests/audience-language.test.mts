import assert from "node:assert/strict"
import test from "node:test"
import { load } from "cheerio"
import { inspectSocialPresence } from "../src/application/social-strategy/reconnaissance"
import { emptyDiscovery } from "../src/blueprints/social/brand-discovery/model"
import { prepareReview, ReviewConflict, readOwnerInsights, saveOwnerInsights } from "../src/infrastructure/postgres/social-strategy-store"
import { languageEvidence, attachLanguageEvidence, intakeLocations, currentProposal, type FollowerLocations } from "../src/blueprints/social/strategy/language"
import { type ReconSource, type WeekEvidence } from "../src/blueprints/social/strategy/model"
import { publicLanguages } from "../src/infrastructure/web/social-language"
import { createBrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { strategyProposal } from "./social-strategy-fixture"

const url = "https://www.instagram.com/studio/"
const today = "2026-12-21"
const caption = { "@type":"SocialMediaPosting", author:{url}, datePublished:"2026-12-19", text:"Works on paper", inLanguage:"en-US" }
const reply = { "@type":"Comment", author:{url:"https://instagram.com/visitor/"}, datePublished:"2026-12-20", text:"სად შეიძლება ნახვა?", inLanguage:"ka" }
const read = (data: unknown) => publicLanguages(load(`<script type="application/ld+json">${JSON.stringify(data)}</script>`),url,today)
const source: ReconSource = { channel:"instagram", availability:"accessible", text:"Artwork in silk", capturedAt:today,url }

test("captions, UI, domain, follower total and unattributed posts cannot decide audience language", () => {
  const samples = read([{...caption,comment:[{...reply,author:{url}}, {...reply,author:{}}, {...reply,datePublished:undefined}]},
    {...caption,author:{url:"https://instagram.com/elsewhere/"},comment:[reply]}])!
  assert.equal(samples.captions!.counts.en,1)
  assert.equal(samples.comments,null)
  const [report] = languageEvidence([{...source, publicLanguages:samples, text:"Followers 70,800, Language: English, Tbilisi"}],[],"ka")
  assert.equal(report!.audienceEvidence,"unknown")
  assert.equal(report!.contentLanguage,"ka")
  assert.equal(read({ ...caption, datePublished:"2027-01-01", comment:[reply] }),undefined)
})

test("dated third-party comments are deduplicated, anonymous and separate from follower location", () => {
  const sample = read({"@graph":[{...caption, comment:[reply,reply,
    {...reply,datePublished:"2026-12-25"}, {...reply,author:{url:"https://facebook.com/visitor"}},
    {...reply,text:"@ME ❤️"}, {...reply,text:"Hello there",inLanguage:null},
    {...reply,text:"ძალიან მომეწონა!",inLanguage:undefined}, {...reply,text:"Good job",inLanguage:"en"}]}]})!
  assert.deepEqual(sample.comments?.counts,{ka:1,en:1,other:0,unknown:1,georgianScript:1,latinScript:1})
  assert.equal(sample.comments?.first,"2026-12-20")
  assert.doesNotMatch(JSON.stringify(sample),/visitor|სად|Hello|Good job|author/)
  const signals=languageEvidence([{...source,publicLanguages:sample}],[],"ka")
  assert.equal(signals[0]!.audienceEvidence,"commentsOnly")
  assert.equal(signals[0]!.followerLocations,null)
  const original = strategyProposal()
  const recorded = attachLanguageEvidence(original,signals)
  assert.equal(recorded.channels.find(x=>x.channel==="instagram")?.languageEvidence?.comments?.counts.ka,1)
  assert.equal(recorded.channels.find(x=>x.channel==="facebook")?.languageEvidence,undefined)
  assert.equal(original.channels[1]!.languageEvidence,undefined)
})

const entry: FollowerLocations = {
  channel:"instagram", profileUrl:"https://instagram.com/Studio", asOf:"2026-12-20", confirmed:true, unit:"percent",
  source:"client_screenshot", cities:[{name:"Tbilisi",value:52.2}], countries:[{name:"GE",value:71.8}],
}
const week: WeekEvidence = {
  week:"2026-12-14", reviewedAt:today, availability:"available",businessContext:"",unknowns:[],observations:[],execution:[],
}

test("owner-provided locations survive an inaccessible account without establishing language", () => {
  const [ig,fb]=languageEvidence([{...source,availability:"unknown"},{...source,channel:"facebook",url:"https://facebook.com/studio/"}],
    [{ ...week, followerLocations:[{...entry,asOf:"2026-12-21",cities:[{ name:"Tbilisi", value:-8 }]},
      {...entry,asOf:"2026-12-26"}, {...entry,asOf:today,profileUrl:"https://instagram.com/elsewhere"},entry,{...entry,asOf:"2026-12-12"}]}],"en")
  assert.equal(ig!.audienceEvidence,"unknown")
  assert.equal(ig!.followerLocations?.asOf,entry.asOf)
  assert.deepEqual(ig!.followerLocations?.cities,entry.cities)
  assert.equal(ig!.followerLocations?.unit,"percent")
  assert.equal(fb!.audienceEvidence,"unknown")
  assert.equal(fb!.followerLocations,null)
  assert.doesNotMatch(JSON.stringify(ig), /instagram\.com|Studio|profileUrl|confirmed/u)
})

test("only confirmed, bounded, non-identifying top locations from the authorized intake path survive",() => {
  for(const invalid of [
    {confirmed:false}, {channel:"facebook"}, {profileUrl:"https://example.com/studio"}, {source:"authorized_api"},
    {asOf:"2026-02-31"},{asOf:"2026-12-22"}, {cities:[],countries:[]}, {unit:"impressions"},
    {cities:[{name:"a@example.com",value:1}]}, {cities:[{name:"Paris",value:1},{name:" PARIS ",value:2}]},
    {cities:[{name:"Paris",value:53},{name:"Bonn",value:48}]},{cities:[{name:"Paris",value:NaN}]}, {unit:"count"},
  ]) assert.throws(()=>intakeLocations([{...entry,...invalid} as FollowerLocations],today))
  const untrusted={...entry,profileUrl:"https://instagram.com/Studio?token=private_data",
    cities:[{name:"თბილისი",value:51,raw:"private_data"}],screenshot:"private_data"}
  assert.doesNotMatch(JSON.stringify(intakeLocations([untrusted],today)),/private_data/)
  assert.throws(()=>intakeLocations([entry,entry],today))
  const api: FollowerLocations={...entry,source:"authorized_api",unit:"count",countries:[{name:"GE",value:129}],cities:[]}
  assert.equal(intakeLocations([api],today,"authorized_api")[0]!.countries[0]!.value,129)
})

test("conflicting same-day insights or disabled input cannot select a market, legacy languages disappear", () => {
  const conflict = {...entry,cities:[{name:"Berlin",value:50}]}
  const signals=languageEvidence([source],[{...week,followerLocations:[entry,conflict]}],"en")
  assert.equal(signals[0]!.followerLocations,null)
  assert.equal(languageEvidence([source],[{...week,availability:"unavailable",followerLocations:[entry]}],"ka")[0]!.followerLocations,null)
  const proposal=attachLanguageEvidence(strategyProposal(),signals)
  const row=proposal.channels.find(r=>r.channel==="instagram")!
  Object.assign(row.languageEvidence!,{followers:{counts:{ka:88}},audienceEvidence:"followersOnly"})
  assert.doesNotMatch(JSON.stringify(currentProposal(proposal)), /followersOnly|followers|88/)
  assert.equal(currentProposal(proposal)!.channels.find(r=>r.channel==="instagram")!.languageEvidence!.audienceEvidence,"unknown")
})

test("a screenshot can be recorded alone. Concurrent edits, older data and forged API origin are rejected", () => {
  const input={week:week.week,followerLocations:[entry]}
  const initial=prepareReview(undefined,input,today)
  assert.equal(initial.availability,"available")
  assert.throws(()=>prepareReview(initial,input,today),ReviewConflict)
  assert.throws(()=>prepareReview(initial,{...input, expectedReviewedAt:"stale"},today),ReviewConflict)
  assert.throws(()=>prepareReview(initial,{...input, expectedReviewedAt:today,followerLocations:[{...entry, asOf:"2026-10-15"}]},today),ReviewConflict)
  const api: FollowerLocations={...entry,source:"authorized_api",asOf:"2026-12-21",unit:"count",countries:[{name:"GE",value:129}],cities:[]}
  assert.throws(()=>prepareReview(undefined,{...input,followerLocations:[api]},today))
  const extra=prepareReview(initial,{...week,followerLocations:[api],observations:[{level:"public", observation:"test",source:"studio"}]},today,"authorized_api")
  const merged=prepareReview(extra,{...input,expectedReviewedAt:today},today)
  assert.equal(merged.observations.length,1)
  assert.equal(merged.followerLocations!.length,2)
  assert.equal(languageEvidence([source],[merged],"ka")[0]!.followerLocations!.source,"authorized_api")
  const changed=prepareReview(merged,{...week,execution:["new week note"]},today)
  assert.deepEqual(changed.followerLocations,merged.followerLocations)
})

test("owner-only reads scope the brand, week and identity, omitting private legacy claims", async()=>{
  const verified:string[][]=[]
  const pool={query:async(sql:string,params:string[])=>{
    assert.match(sql,/w.owner_user_id=\$1 AND b.id=\$2/)
    assert.match(sql,/r.week_start=\$3/)
    verified.push(params)
    return params[0]==="owner"?{rowCount:1,rows:[{payload:{...week,followerLanguages:[{ka:22}],followerLocations:[entry]}}]}:{rowCount:0,rows:[]}
  }} as never
  const read=await readOwnerInsights(pool,"owner","brand","2020-01-06")
  assert.doesNotMatch(JSON.stringify(read),/followerLanguages/)
  assert.equal(read!.followerLocations.length,1)
  assert.equal(await readOwnerInsights(pool,"other","brand","2020-01-06"),null)
  assert.deepEqual(verified[0],["owner","brand","2020-01-06"])
})

test("inspect only linked pages, retain the account link but discard language samples on login or account redirects",async()=>{
  const website="https://studio.example/"
  const basis={sessionId:"s",revision:1,confirmedAt:today,payload:emptyDiscovery({notes:"",website,language:"ka"})}
  for (const state of ["ok","login","redirect"]) {
    const pages:string[]=[]
    const sources=await inspectSocialPresence(basis,[],async u=>{
      pages.push(u)
      if (u===website) return {url:u,text:"",socialLinks:["https://instagram.com/p/post/",url]}
      return {url:state==="redirect"?"https://instagram.com/another/":u,
        text:(state==="login"?"Log in to Instagram":"Studio") + " artwork".repeat(20),
        socialLinks:[],publicLanguages:read({...caption,comment:[reply]})!}
    })
    assert.deepEqual(pages,[website,url])
    const data=languageEvidence(sources,[],"ka").find(c=>c.channel==="instagram")!
    assert.equal(data.audienceEvidence,state==="ok"?"commentsOnly":"unknown")
    assert.equal(sources.find(x=>x.channel==="instagram")?.url,url)
  }
})

test("initial and repaired English post copies override Georgian report instructions only for writer jobs", async () => {
  const sent:string[]=[]
  const reason=createBrandReasoner(async()=>{}, {apiKey:"unit-test",fetch:async (_url,init)=>{
    sent.push(JSON.parse(init!.body as string).instructions)
    return Response.json({output:[{content:[{type:"output_text",text:JSON.stringify({body:sent.length===1?"":"ok"})}]}]})
  }})
  const call={step:"post_writer_p1",version:"test",prompt:"Write",input:{contentLanguage:"en"},
    schema:{type:"object",properties:{body:{type:"string"}},required:["body"]}}
  await reason(call)
  await reason({...call,step:"social_strategy"})
  await reason({...call,input:{contentLanguage:"ka"}})
  assert.deepEqual(sent.map(s=>s.match(/output in (\w+)\.$/)?.[1]),["English","English","Georgian","Georgian"])
})

test("a direct social profile supplied as website works even when there is no separate brand website",async()=>{
  const basis={sessionId:"s",revision:1,confirmedAt:today,payload:emptyDiscovery({notes:"",website:url,language:"en"})}
  const pages:string[]=[]
  const sources=await inspectSocialPresence(basis,[],async u=>{
    pages.push(u)
    return {url:u,text:"Profile unavailable",socialLinks:[]}
  })
  assert.deepEqual(pages,[url])
  assert.equal(sources.find(s=>s.channel==="instagram")?.availability,"unknown")
  assert.equal(languageEvidence(sources,[],"en").find(s=>s.channel==="instagram")?.audienceEvidence,"unknown")
})

test("an owner-supplied account can be the sole location source, ambiguous profiles stay unknown", () => {
  const missing: ReconSource={...source,availability:"unknown",url:null}
  const profiles=[entry]
  const get=()=>languageEvidence([missing],[{...week,followerLocations:profiles}],"en")[0]!
  assert.deepEqual(get().followerLocations?.cities,entry.cities)
  profiles.push({...entry,profileUrl:"https://instagram.com/elsewhere"})
  assert.equal(get().followerLocations,null)
  assert.equal(get().audienceEvidence,"unknown")
})

test("private review writes check owner and subscription, lock updates and roll back a stale change",async()=>{
  const commands:string[]=[]
  let stored:WeekEvidence|undefined
  const pool={connect:async()=>({
    release:()=>commands.push("released"),
    query:async (sql:string, params:string[]=[])=>{
      commands.push(sql.split(" ")[0]!)
      if(sql.includes("SELECT b.id FROM brands"))return {rowCount:params[1]==="stranger"?0:1}
      if(sql.includes("workspace_subscriptions"))return {rows:params[0]==="expired"?[]:[
        {plan:"basic",brand_limit:1,paid_at:new Date("2019-01-01"),expires_at:new Date("2999-01-01")}]}
      if(sql.startsWith("SELECT payload")) {
        assert.match(sql,/FOR UPDATE/)
        return {rows:stored?[{payload:stored}]:[]}
      }
      if(sql.startsWith("INSERT INTO social_week_reviews"))stored=JSON.parse(params[2]!)
      return {rows:[]}
    }
  })} as never
  const input={week:"2020-01-06",expectedReviewedAt:null,followerLocations:[{...entry,asOf:"2020-01-10"}]}
  await assert.rejects(saveOwnerInsights(pool,"stranger","brand",input))
  await assert.rejects(saveOwnerInsights(pool,"expired","brand",input))
  assert.equal(commands.includes("INSERT"),false)
  const version=await saveOwnerInsights(pool,"owner","brand",input)
  assert.equal(version,stored?.reviewedAt)
  await assert.rejects(saveOwnerInsights(pool,"owner","brand",input),ReviewConflict)
  const next=await saveOwnerInsights(pool,"owner","brand",{...input,expectedReviewedAt:version,channelReviews:[
    {channel:"instagram",uniqueProspects:2,qualifiedProspects:1,source:"client_log",comparable:false}]})
  assert.notEqual(version,next)
  assert.equal(commands.filter(s=>s==="INSERT").length,2)
  assert.equal(commands.filter(s=>s==="ROLLBACK").length,3)
  assert.equal(stored?.channelReviews?.[0]?.uniqueProspects,2)
  assert.equal(stored?.followerLocations?.length,1)
})
