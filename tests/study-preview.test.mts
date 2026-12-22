import {test} from "node:test"
import assert from "node:assert/strict"
import {randomBytes} from "node:crypto"
import dns from "node:dns/promises"
import {EventEmitter} from "node:events"
import https from "node:https"
import {syncBuiltinESMExports} from "node:module"
import {Readable} from "node:stream"
import sharp from "sharp"
import {homepageCard, summarize} from "../src/lib/preview/website"
import {studyPreview,validStudyPreview,siteWarning,type CheckedSite} from "../src/lib/brand/study-preview"
import {validateStudy} from "../src/lib/brand/free-study"

const raw='<title>Clay — ერთი სახელოსნო</title><link rel="icon" href="/mark.svg"><main><h1>ახალი<br>თიხა,<br>თასი<span>.</span></h1>'+
  '<h2>დღე გავიდა.<br>ხვალ <br>გავაგრძელოთ.</h2><p>მცხეთის<span>სახელოსნო</span>ქმნის კერამიკის ხელნაკეთ ჭიქებს.</p><img src="/bowl.png"></main>'
const website="https://clay.ge/"
const site=summarize(Buffer.from(raw),website)
const card={site,title:site.name,icon:null,image:null}
const input=validateStudy({website,name:"Clay",notes:"ხელნაკეთი ჭიქები."})!

test("site review separates visible headings and keeps punctuation adjacent",()=>{
  assert.deepEqual(site.topics,["ახალი თიხა, თასი.","დღე გავიდა. ხვალ გავაგრძელოთ."])
  assert.equal(site.description,"მცხეთის სახელოსნო ქმნის კერამიკის ხელნაკეთ ჭიქებს.")
  assert.equal(siteWarning(input,card),"")
  assert.ok(siteWarning({...input,name:"Clayco"},card))
  assert.ok(siteWarning({...input,name:"clay.ge"},card))
  assert.ok(siteWarning({...input,notes:"ტექნიკის ქარხნის მეწარმეები სატვირთო მანქანებს აწყობენ"},card))
})

test("only bounded, declared same-origin artwork reaches the safe preview",async t=>{
  const calls:string[]=[]
  const photo=await sharp({create:{width:20,height:12,channels:3,background:"green"}}).png().toBuffer()
  const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#06080d"/><path d="M7 24Q18 8 32 19T57 14" stroke="white" fill="none" stroke-width="5"/></svg>'
  let page=raw,icon=svg,redirect=false,mixed=false
  t.mock.method(dns,"resolve4",async(host:string)=>{
    assert.equal(host,"clay.ge")
    return mixed?["1.1.1.1","127.0.0.1"]:["1.1.1.1"]
  })
  t.mock.method(https,"request",(url:URL,opts:https.RequestOptions,respond:(res:Readable)=>void)=>{
    calls.push(url.href)
    assert.equal(opts.family,4)
    assert.equal(opts.agent,false)
    assert.ok(opts.lookup)
    assert.deepEqual(Object.keys(opts.headers??{}).sort(),["Accept","Accept-Encoding","User-Agent"])
    const root=url.pathname==="/",logo=url.pathname==="/mark.svg"
    const res=Object.assign(Readable.from([root?Buffer.from(page):logo?Buffer.from(icon):photo]),{
      statusCode:redirect&&!root?302:200,headers:{"content-type":root?"text/html":logo?"image/svg+xml":"image/png",location:"https://elsewhere.ge/b.png"}
    })
    return Object.assign(new EventEmitter(),{end:()=>respond(res)})
  })
  syncBuiltinESMExports()
  t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports()})
  const good=await homepageCard(website)
  assert.deepEqual(good.site,site)
  for(const image of [good.icon,good.image])assert.match(image??"",/^data:image\/webp;base64,/)
  assert.deepEqual(calls.sort(),[website,website+"bowl.png",website+"mark.svg"])
  calls.length=0
  page=raw.replace("/mark.svg","https://other.com/mark.png").replace("/bowl.png","/other.png?tracking=y")
  const limited=await homepageCard(website)
  assert.equal(limited.image,null)
  assert.equal(limited.icon,null)
  assert.deepEqual(calls,[website])
  page=raw
  icon=svg.replace("<path",'<image href="https://other.ge/file.png"/><path')
  assert.equal((await homepageCard(website)).icon,null)
  redirect=true
  assert.equal((await homepageCard(website)).image,null)
  assert.ok(calls.every(url=>url.startsWith(website)))
  mixed=true
  await assert.rejects(homepageCard(website),/unavailable/)
})

test("study preview cannot be replayed across owners, changed fields, expired checks, or an unacknowledged mismatch",async t=>{
  const secret=process.env.BETTER_AUTH_SECRET
  process.env.BETTER_AUTH_SECRET=randomBytes(32).toString("hex")
  t.after(()=>{if(secret===undefined)delete process.env.BETTER_AUTH_SECRET;else process.env.BETTER_AUTH_SECRET=secret})
  const data=new FormData()
  const preview=async (name:string)=>{
    const result=await studyPreview("u",{...input,name},async()=>card)
    assert.equal(result.status,200)
    assert.match(result.headers.get("cache-control")??"",/no-store/)
    const checked:CheckedSite=await result.json()
    data.set("preview",checked.token)
    return checked
  }
  assert.equal(validStudyPreview("u",input,data),false)
  assert.equal(validStudyPreview("u",{...input,website:""},data),true)
  const ok=await preview(input.name)
  assert.equal(ok.warning,"")
  assert.ok(validStudyPreview("u",input,data))
  assert.ok(!validStudyPreview("v",input,data))
  for(const changed of [{website:"https://other.ge/"},{name:"Other"},{notes:"Other"},{topic:"Other"},{voice:"formal"}])
    assert.ok(!validStudyPreview("u",{...input,...changed},data))
  const alternative={...input,name:"Unrelated"}
  const other=await preview(alternative.name)
  assert.ok(other.warning)
  assert.ok(!validStudyPreview("u",alternative,data))
  data.set("preview",other.token.replace(".1.",".0."))
  assert.ok(!validStudyPreview("u",alternative,data))
  data.set("preview",other.token)
  data.set("websiteVerified","yes")
  assert.ok(validStudyPreview("u",alternative,data))
  const now=Date.now()
  t.mock.method(Date,"now",()=>now+16*60_000)
  assert.ok(!validStudyPreview("u",alternative,data))
  const denied=await studyPreview("u",input,async()=>{throw Error("private resolver details")})
  assert.equal(denied.status,422)
  assert.doesNotMatch(await denied.text(),/private resolver details/)
  const pending=studyPreview("u",input,async()=>card)
  assert.equal((await studyPreview("u",input,async()=>card)).status,429)
  assert.equal((await pending).status,200)
})
