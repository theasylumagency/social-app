import assert from "node:assert/strict"
import {randomBytes} from "node:crypto"
import {createRequire,Module} from "node:module"
import {test,type TestContext} from "node:test"
import type {Pool} from "pg"
import {validateStudy} from "../src/lib/brand/free-study"
import {intakeBrief,intakeSource,type IntakeSuggestion} from "../src/lib/brand/study-intake"
import {studyIntake,revisePreview,validStudyPreview,type StudyIntake} from "../src/lib/brand/study-preview"
import {runStudyIntake} from "../src/worker/study-intake"

const site={name:"River — სახელოსნო",url:"https://river.ge/",contact:false,
  description:"ჩვენ ვამზადებთ ხელნაკეთ ავეჯს.",topics:["ავეჯი შეკვეთით"]}
const card={site,title:site.name,icon:null,image:null,context:"ვმუშაობთ პატარა ბინების მფლობელებთან."}
const input=validateStudy({website:"river.ge",name:"",notes:""})!
const manual=validateStudy({website:"",name:"River",notes:site.description})!
const proposal:IntakeSuggestion={name:"River",offer:"ხელნაკეთი ავეჯი",offerQuote:"ხელნაკეთ ავეჯს",
  audience:"პატარა ბინების მფლობელები",audienceQuote:"პატარა ბინების მფლობელებთან",questions:[]}

function env(t:TestContext,key:string,value:string){
  const before=process.env[key]
  process.env[key]=value
  t.after(()=>{if(before===undefined)delete process.env[key];else process.env[key]=before})
}

test("a complete website is read once and reviewed without questions or silently adopting summaries as founder facts",async t=>{
  env(t,"BETTER_AUTH_SECRET",randomBytes(32).toString("hex"))
  let reads=0
  const reply=await studyIntake("owner",input,async source=>{
    assert.deepEqual(source,intakeSource(input,card))
    return proposal
  },async()=>{reads++;return card})
  assert.equal(reply.status,200)
  assert.match(reply.headers.get("cache-control")!,/no-store/)
  const review:StudyIntake=await reply.json()
  assert.equal(review.name,"River")
  assert.equal(review.warning,"")
  assert.equal(review.offer,proposal.offer)
  assert.equal(review.audience,proposal.audience)
  assert.deepEqual(review.questions,[])
  assert.ok(!("context" in review)&&!("offerQuote" in review))

  const confirmed={...input,name:review.name}
  const form=new FormData()
  form.set("preview",review.token)
  assert.ok(validStudyPreview("owner",confirmed,form))
  assert.ok(!validStudyPreview("owner",{...confirmed,notes:review.offer},form))

  form.set("intakeName",review.name)
  form.set("intakeToken",review.token)
  const edited={...confirmed,notes:"მიწოდება მხოლოდ თბილისში."}
  assert.equal(revisePreview("other",edited,form).status,409)
  assert.equal(revisePreview("owner",{...edited,website:"https://other.ge/"},form).status,409)
  const fresh=await revisePreview("owner",edited,form).json()
  assert.equal(reads,1)
  assert.equal(fresh.warning,"")
  assert.equal(fresh.token.split(".")[0],review.token.split(".")[0])
  form.set("preview",fresh.token)
  assert.ok(validStudyPreview("owner",edited,form))
  assert.ok(!validStudyPreview("owner",confirmed,form))
  const issued=Date.now()
  t.mock.method(Date,"now",()=>issued+16*60_000)
  assert.equal(revisePreview("owner",edited,form).status,409)
  assert.ok(!validStudyPreview("owner",edited,form))
})

test("unsupported claims, duplicate questions and requests for secrets are filtered; manual answers keep the supplied name",async()=>{
  const source=intakeSource(input,card)
  const result=intakeBrief(input,source,{...proposal,name:"Not in source",offerQuote:"missing evidence",
    questions:[{id:"onsite",evidence:"პაროლი",alternative:""},{id:"audience",evidence:"",alternative:""},
      {id:"priority",evidence:"ავეჯი",alternative:"მაგიდა"},{id:"priority",evidence:"ავეჯი",alternative:"მაგიდა"}]})
  assert.equal(result.name,"River")
  assert.equal(result.offer,site.description)
  assert.deepEqual(result.questions,[])
  const ask={id:"audience" as const,evidence:"",alternative:""}
  const response=await studyIntake("owner",manual,async()=>({...proposal,name:"Other",questions:[ask]}),
    async()=>{throw Error("manual intake must not read a website")})
  assert.equal(response.status,200)
  const brief:StudyIntake=await response.json()
  assert.equal(brief.name,manual.name)
  assert.equal(brief.token,"")
  assert.equal(brief.audience,"")
  assert.deepEqual(brief.questions.map(q=>[q.id,q.required]),[["audience",false]])
  assert.match(brief.questions[0]!.text,/ვინ მოგმართა/)
})

test("a title with a slogan and incomplete model output cannot obscure a clear service",()=>{
  const title="UNDA — რაც უნდა კეთდებოდეს, კეთდება."
  const source={name:title,title,description:"UNDA-ს AI გუნდი თქვენი ბიზნესის სოციალურ მედიაზე ზრუნავს. გადაწყვეტილება თქვენია, საქმე ჩვენი.",headings:[],context:""}
  const review=intakeBrief(input,source,{name:title,offer:"",offerQuote:"",audience:"",audienceQuote:"",
    questions:[{id:"audience",evidence:"",alternative:""},{id:"priority",evidence:"მედია",alternative:"პოსტები"}]})
  assert.equal(review.name,"UNDA")
  assert.equal(review.offer,"UNDA-ს AI გუნდი თქვენი ბიზნესის სოციალურ მედიაზე ზრუნავს.")
  assert.deepEqual(review.questions,[])
  const sparse=intakeBrief(input,{...source,description:"სულ სხვა სამყარო."},{...proposal,questions:[]})
  assert.equal(sparse.offer,"")
  assert.deepEqual(sparse.questions.map(q=>q.id),["offer"])
})

test("the question about focus requires two different service names in the actual source",()=>{
  const source={...intakeSource(input,card),headings:["ავეჯი","რემონტი"]}
  const choice={id:"priority" as const,evidence:"ავეჯი",alternative:"რემონტი"}
  const reader=intakeBrief(input,source,{...proposal,questions:[choice,choice]})
  assert.equal(reader.questions.length,1)
  assert.match(reader.questions[0]!.text,/ავეჯი.*რემონტი/)
  for(const alternative of ["ავეჯი","მონტაჟი"])assert.equal(
    intakeBrief(input,source,{...proposal,questions:[{...choice,alternative}]}).questions.length,0)
})

test("reader failure stops before model use; missing inference preserves the website excerpt and manual path",async t=>{
  env(t,"BETTER_AUTH_SECRET",randomBytes(32).toString("hex"))
  let calls=0
  const suggest=async()=>{calls++;throw Error("private model details")}
  const failed=await studyIntake("owner",input,suggest,async()=>({...card,site:{...site,url:"https://other.ge/"}}))
  assert.equal(failed.status,422)
  assert.equal(calls,0)
  const web:StudyIntake=await (await studyIntake("owner",input,suggest,async()=>card)).json()
  assert.equal(calls,1)
  assert.equal(web.name,"River")
  assert.equal(web.offer,site.description)
  assert.ok(web.token)
  const fallback:StudyIntake=await (await studyIntake("owner",manual,suggest)).json()
  assert.equal(fallback.questions[0]?.id,"audience")
  assert.equal(fallback.questions[0]?.required,false)
  assert.doesNotMatch(JSON.stringify(fallback),/private model details/)
})

test("intake shares an independent owner budget across sources; one capped request, no repair or transport retry",async t=>{
  env(t,"OPENAI_API_KEY","test-only")
  env(t,"UNDA_STUDY_DAILY_LIMIT","40")
  const sql:string[]=[],values:unknown[]=[]
  let allowed=true,locked=false
  const query=async (text:string,args:unknown[]=[])=>{
    sql.push(text);values.push(args)
    if(text.startsWith("INSERT")){
      assert.match(text,/model_usage/)
      assert.match(text,/owner_id=.*stage='study'.*step='intake'/)
      assert.match(text,/study_daily_totals/)
      assert.equal(args[3],40)
    }
    return {rowCount:allowed?1:0}
  }
  const db={query,connect:async()=>{locked=true;return {query,release:()=>{locked=false}}}} as unknown as Pool
  const source=intakeSource(manual,null)
  let attempts=0
  const transport:typeof fetch=async (_url,options)=>{
    assert.equal(locked,false)
    const body=JSON.parse(String(options?.body))
    assert.equal(body.store,false)
    assert.equal(body.max_output_tokens,760)
    assert.deepEqual(JSON.parse(body.input),source)
    attempts++
    if(attempts===2)return new Response(null,{status:429})
    return Response.json({status:"completed",output:[{content:[{type:"output_text",text:JSON.stringify(attempts===1?proposal:{invalid:true})}]}],
      usage:{input_tokens:60,output_tokens:40}})
  }
  assert.deepEqual(await runStudyIntake(db,"owner",source,transport),proposal)
  await assert.rejects(runStudyIntake(db,"owner",source,transport),/MODEL_HTTP_429/)
  await assert.rejects(runStudyIntake(db,"owner",source,transport),/MODEL_CONTRACT/)
  allowed=false
  assert.equal(await runStudyIntake(db,"owner",intakeSource(input,card),transport),undefined)
  assert.equal(attempts,3)
  assert.equal(sql.filter(s=>s.startsWith("UPDATE model_usage")).length,3)
  assert.doesNotMatch(sql.join(" "),/INSERT INTO (free_studies|study_windows|study_daily_totals|brands)/)
  assert.doesNotMatch(JSON.stringify(values),/test-only|River|ავეჯ/)
})

test("research POST gates both starts, reserves only on confirmation and keeps explicit no-site distinct from fallback",async t=>{
  // Isolate framework, persistence and job dispatch. Exercise the actual route,
  // form parser, input validation, signature checks and measurement receipt.
  const require=createRequire(import.meta.url)
  const replace=(name:string,exports:object)=>{
    const filename=require.resolve(name),original=require.cache[filename]
    require.cache[filename]=Object.assign(new Module(filename),{filename,exports,loaded:true})
    t.after(()=>{if(original)require.cache[filename]=original;else delete require.cache[filename]})
  }
  const origin="https://app.invalid",url=origin+"/research/action"
  let eligible=true,paid=false,admitted=0,queued=0,verified=true,retry=false,allowed=true
  replace("../src/lib/brand/free-study.ts",{validateStudy,canStartStudy:()=>eligible,getFreeStudy:()=>retry?{status:"failed"}:null})
  replace("../src/lib/brand/free-research.ts",{queueFreeResearch:()=>{queued++;return {brand:"sample"}}})
  replace("../src/lib/brand/study-metrics.ts",{admitStudy:()=>{admitted++;return allowed}})
  replace("../src/lib/brand/access.ts",{subscribed:()=>paid})
  replace("../src/lib/auth/environment.ts",{authOrigin:()=>origin})
  replace("../src/infrastructure/postgres/studio-access.ts",{studioEnabled:()=>true})
  let taken=false
  replace("../src/lib/brand/claims.ts",{studyTaken:()=>taken})
  replace("../src/infrastructure/postgres/workspace-store.ts",{ensurePersonalWorkspace:()=>({workspaceId:"w"})})
  replace("../src/app/_server/auth.ts",{currentSession:()=>({user:{id:"owner",emailVerified:verified}})})
  replace("../src/app/_server/database.ts",{getDatabasePool:()=>({})})
  replace("../src/app/_server/active-brand.ts",{rememberBrand:()=>{}})
  replace("../src/app/_server/sandbox.ts",{testingPayments:()=>true})
  replace("../src/app/_server/visitor.ts",{visitor:()=>({})})
  replace("next/server",{after:()=>{}})
  env(t,"SOCIAL_CREATIVE_ENABLED","true")
  env(t,"SOCIAL_F1_ENABLED","true")
  env(t,"BETTER_AUTH_SECRET",randomBytes(32).toString("hex"))
  const route=require.resolve("../src/app/research/action/route.ts")
  const {POST}:typeof import("../src/app/research/action/route")=require(route)
  t.after(()=>{delete require.cache[route]})
  const submit=(data:Record<string,string>,accept="application/json",from=origin)=>POST(new Request(url,{
    method:"POST",headers:{origin:from,accept,cookie:"unda_choice_v1=10"},body:new URLSearchParams(data)}))

  const start={...manual,action:"start",confirm:"yes"}
  assert.equal((await submit(start,"application/json","https://other.invalid")).status,403)
  verified=false
  assert.match((await (await submit(start)).json()).redirect,/^\/login/)
  verified=true;paid=true
  assert.equal((await (await submit(start)).json()).redirect,"/cabinet?tab=brand")
  paid=false;eligible=false
  assert.equal((await submit(start)).status,400)
  eligible=true
  for(const invalid of [{notes:"short"},{name:""},{website:"linkedin.com/business"},{website:"127.0.0.1"}]){
    assert.equal((await submit({...start,...invalid})).status,400)
    assert.equal((await submit({...start,...invalid,action:"intake"})).status,400)
  }
  assert.equal((await submit({...start,confirm:""})).status,409)
  assert.equal((await submit({...start,website:input.website,preview:"forged",noSite:"yes"})).status,409)
  // A site with a study in another account is refused before the review and at the start.
  taken=true
  for(const action of ["intake","start"]){
    const refused=await submit({...start,action,website:input.website})
    assert.equal(refused.status,409)
    assert.equal((await refused.json()).issue,"taken")
  }
  taken=false
  assert.equal(admitted,0)
  const draft=await submit({...manual,action:"intake"})
  assert.equal((await draft.json()).name,manual.name)
  assert.equal(admitted,0)
  assert.equal(queued,0)

  allowed=false
  assert.equal((await submit(start)).status,429)
  assert.equal(queued,0)
  allowed=true
  const explicit=await submit({...start,noSite:"yes"})
  assert.deepEqual(await explicit.json(),{started:true,redirect:"/cabinet?tab=overview&from=no-site"})
  assert.match(explicit.headers.get("set-cookie")??"",/unda_pending_research=research_start/)
  assert.deepEqual(await (await submit(start)).json(),{started:true,redirect:"/cabinet?tab=overview"})
  const info:StudyIntake=await (await studyIntake("owner",input,async()=>proposal,async()=>card)).json()
  const checked=await submit({...start,name:info.name,notes:"",website:input.website,noSite:"yes",preview:info.token})
  assert.deepEqual(await checked.json(),{started:true,redirect:"/cabinet?tab=overview"})
  retry=true
  const retried=await submit({action:"retry",confirm:"yes"},"text/html")
  assert.equal(retried.status,303)
  assert.equal(retried.headers.get("location"),origin+"/cabinet?tab=overview")
  assert.equal(queued,4)
})

test("a workshop with a known address needs audience context, not a delivery area",()=>{
  const input={name:"კერამიკის სახელოსნო",notes:"მცხეთაში კერამიკის სახელოსნო გვაქვს. ჭურჭელს ვამზადებთ და მასტერკლასებს ვატარებთ.",website:""}
  for(const id of ["delivery","onsite"] as const){
    const reader=intakeBrief(input,intakeSource(input,null),{...proposal,name:input.name,offer:"ამზადებს ჭურჭელს",offerQuote:"ჭურჭელს",audience:"მცხეთის მცხოვრებლები",audienceQuote:"მცხეთაში",
      questions:[{id,evidence:"მასტერკლასებს",alternative:""}]})
    assert.equal(reader.audience,"")
    assert.deepEqual(reader.questions.map(q=>q.id),["audience"])
    assert.equal(reader.questions[0]?.required,false)
  }
})
