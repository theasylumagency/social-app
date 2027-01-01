import { readChannelStudy, researchChannels, researchScope, retryChannelStudy, runChannelStudy } from "../src/infrastructure/postgres/channel-study"
import { approveStrategy } from "../src/infrastructure/postgres/social-strategy-store"
import { completeCouncilProse } from "../src/blueprints/social/strategy/council"
import { operatingStrategySchema, validateStrategyProposal } from "../src/blueprints/social/strategy/model"
import { validateSchema } from "../src/blueprints/social/brand-discovery/validation"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { channelReasoner, connectedFixture } from "./channel-study-fixture"
import { verifiedPeers } from "../src/blueprints/social/brand-discovery/markets"
import { advanceDiscovery } from "../src/application/brand-discovery/advance"
import { emptyDiscovery, type DiscoverySession } from "../src/blueprints/social/brand-discovery/model"
import { fixtureReasoner, understanding } from "./brand-discovery-fixture"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import test from "node:test"
import { Pool } from "pg"
import { independentFacts } from "../src/blueprints/social/strategy/council"
import { planningEvidenceSnapshot } from "../src/blueprints/social/weekly-planning/account-evidence"
import { claimDiscovery, confirmDiscovery, finishDiscoveryStep, saveDiscoveryDraft, startPaidDiscovery } from "../src/infrastructure/postgres/brand-discovery-store"
import { editMaterials, MaterialConflict, ownerCorrection, readMaterials } from "../src/infrastructure/postgres/brand-materials-store"
import { withinStudio } from "../src/infrastructure/postgres/studio-access"
import { readStrategyView, proposeStrategy, retryStrategy } from "../src/infrastructure/postgres/social-strategy-store"
import { runDirectorTurn, startDirectorTurn } from "../src/infrastructure/postgres/director-conversation"
import { runSocialStrategy } from "../src/worker/social-strategy"
import { completeFixture, note } from "./brand-discovery-fixture"
import { strategyProposal } from "./social-strategy-fixture"
import { provider } from "./short-study-fixture"

test("an independent estimate omits spending preference, preserves product prices and commercial constraints",()=>{
  const clean=independentFacts({price:240, observation:"მიწოდება 2 დღეში. ბიუჯეტი ათასი ლარია.",
    terms:["შეკვეთას ერთი დღე სჭირდება.","რეკლამისთვის ფული არ მაქვს."],adSpend:900,
    founderNote:"1300 GEL", parent:{previousProposal:{budget:"yes"}}, availableBudget:false})
  assert.deepEqual(clean,{price:240,observation:"მიწოდება 2 დღეში.",terms:["შეკვეთას ერთი დღე სჭირდება."],parent:{}})
})

test("paid cabinet preserves amendments, retries the missing advice only, and shares the assigned audience without an estimate",
 {skip:!process.env.DATABASE_URL}, async t=>{
  const env={BILLING_MODE:process.env.BILLING_MODE,OPENAI_API_KEY:process.env.OPENAI_API_KEY}
  process.env.BILLING_MODE="flitt-sandbox"
  process.env.OPENAI_API_KEY="test-only"
  const restore=globalThis.fetch
  t.after(()=>{globalThis.fetch=restore
    for(const [k,v] of Object.entries(env))if(v===undefined)delete process.env[k];else process.env[k]=v
  })
  const connectionString=process.env.DATABASE_URL
  const admin=new Pool({connectionString})
  const schema="strategy_team_"+randomUUID().replaceAll("-","")
  await admin.query("CREATE SCHEMA "+schema)
  const db=new Pool({connectionString,options:"-c search_path="+schema})
  t.after(async()=>{await db.end(); await admin.query("DROP SCHEMA "+schema+" CASCADE");await admin.end()})
  const path=new URL("../db/migrations/",import.meta.url)
  for(const f of (await readdir(path)).filter(f=>f.endsWith(".sql")).sort())
    await db.query(await readFile(new URL(f,path),"utf8"))
  await db.query(`
    INSERT INTO auth_user(id,name,email,"emailVerified") VALUES ('u','User','u@example.test',true),('v','Other','v@example.test',true);
    INSERT INTO workspaces(id,owner_user_id) VALUES ('w','u'),('other','v');
    INSERT INTO brands(id,created_at,workspace_id) VALUES ('a',now(),'w'),('b',now(),'w');
    INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period)
      VALUES ('c','w','studio','month',100,'approved',now(),now()+interval '1 month','studio','month');
    INSERT INTO brand_profiles(brand_id,name) VALUES ('a','Workshop'),('b','Other brand');
  `)
  assert.equal(await readMaterials(db,"v","a"),null)
  const first=await readMaterials(db,"u","a")
  assert.match(first!.markdown,/Workshop/)
  const body="ახალი ვადა სამი დღეა. ![embed](https://example.org) <script>"
  const edited=await editMaterials(db,"u","a",body,first!.version)
  assert.ok(!edited.markdown.includes("![embed]") && !edited.markdown.includes("<script>"))
  assert.equal((await ownerCorrection(db,"u","a"))?.text,body)
  assert.equal((await ownerCorrection(db,"v","a")),null)
  assert.equal((await readMaterials(db,"u","b"))?.body,"")
  await assert.rejects(()=>editMaterials(db,"u","a","overwrite",first!.version),MaterialConflict)
  await db.query("UPDATE brand_profiles SET notes=$1 WHERE brand_id='a'",[note])
  await withinStudio("u","a",()=>connectedFixture(db,"u","a",["facebook","instagram","linkedin"]))
  const scope=await researchScope(db,"u","a")
  const input={website:"",notes:"Workshop\n"+note,language:"ka" as const}
  const draft=await saveDiscoveryDraft(db,"u",randomUUID(),input,"a")
  assert.ok(await withinStudio("u","a",()=>startPaidDiscovery(db,"u","a",draft,scope.key,input)))
  const lease=(await claimDiscovery(db,"u",draft.id))!
  const complete=await completeFixture(lease.session)
  complete.payload.paidResearch=await withinStudio("u","a",()=>researchChannels(db,"u","a",complete,channelReasoner()))
  assert.equal(complete.payload.paidResearch.reports.length,3)
  await finishDiscoveryStep(db,lease.session,lease.token,complete.payload,"ready")
  await db.query("UPDATE social_provider_account_bindings SET connection_status='disconnected' WHERE brand_id='a' AND channel='linkedin'")
  await assert.rejects(()=>withinStudio("u","a",()=>confirmDiscovery(db,"u",draft.id,draft.revision,[],"ka")),/კვლევის არხები შეიცვალა/)
  await db.query("UPDATE social_provider_account_bindings SET connection_status='connected' WHERE brand_id='a' AND channel='linkedin'")
  await withinStudio("u","a",()=>confirmDiscovery(db,"u",draft.id,draft.revision,[],"ka"))
  assert.deepEqual((await withinStudio("u","a",()=>readChannelStudy(db,"u","a")))?.reports,complete.payload.paidResearch.reports)
  const ready=await readMaterials(db,"u","a")
  assert.equal(ready?.body,body)
  assert.match(ready!.markdown,/Workshop repairs leather/)
  await assert.rejects(()=>editMaterials(db,"u","a","stale",edited.version),MaterialConflict)
  const asks:Parameters<typeof provider>[0]=[]
  const opinion={decision:"brand first choice",basis:"public evidence",tradeoff:"cost of choice",reversibleTest:"one reversible test"}
  const audience="პირველი შეფასების მსურველები"
  const growth={audience,byChannel:["facebook","linkedin","instagram"].map(channel=>({channel,audience:channel+" audience"})),
    pathway:"commercial action",milestones:"dated markers",trialSpend:"first estimate",goalSpend:"complete estimate",measurement:"how to measure"}
  const plan=strategyProposal()
  plan.channels.forEach(c => { c.action="continue" })
  plan.channels.push({channel:"linkedin",action:"doNotUse",role:"prospects",reason:"unknown"})
  plan.reconnaissance.push({channel:"linkedin",status:"unknown",observation:"unknown",sourceUrl:null,excerpt:null})
  const mocks={
    brand_strategist:()=>({...opinion,brandMemory:null}),
    independent_strategist:()=>({...opinion,decision:"independent first choice"}),
    growth_strategist:()=>growth,
    independent_spend_review:()=>({weakPoint:"assumptions",lowerCost:"alternative"}),
    social_strategy:()=>({...plan,brandMemory:null,weeklyGoal:"weekly goal",spend:"recommended range",reviewWhen:"review next week"})
  }
  // Transition from the saved free preview without fabricating owner approval.
  const basis={sessionId:draft.id,revision:draft.revision,confirmedAt:"",payload:complete.payload}
  await db.query("INSERT INTO social_strategies(id,brand_id,owner_user_id,revision,status,payload) VALUES($1,'a','u',1,'proposed',$2)",
    [draft.id,{basis,proposal:plan}])
  const job=await withinStudio("u","a",()=>proposeStrategy(db,"u",{id:randomUUID(),brandId:"a"}))
  assert.equal(job.revision,2)
  const run=()=>withinStudio("u","a",()=>runSocialStrategy(db,"u",job.id))
  globalThis.fetch=provider(asks,{...mocks,growth_strategist:()=>undefined})
  await run()
  const failed=(await readStrategyView(db,"u","a")).latest!
  assert.equal(failed.status,"failed")
  assert.equal(failed.payload.council?.brand,undefined)
  assert.deepEqual(failed.payload.council?.independent,mocks.independent_strategist())
  assert.ok(!asks[0]?.input.includes("brand first choice"))
  assert.match(asks[1]!.input,/independent first choice/)
  await withinStudio("u","a",()=>retryStrategy(db,"u","a",job.id))
  globalThis.fetch=provider(asks,mocks)
  await run()
  const done=(await readStrategyView(db,"u","a")).latest!
  assert.equal(done.status,"proposed")
  assert.equal(asks.length,5)
  assert.equal(done.payload.proposal?.weeklyBrief?.audience,audience)
  assert.equal(done.payload.proposal!.weeklyBrief?.goal,"weekly goal")
  const weekly=planningEvidenceSnapshot(done,[],new Date().toISOString(),"2026-12-28")
  assert.ok(!JSON.stringify(weekly).includes("first estimate"))
  assert.match((await readMaterials(db,"u","a"))!.growth!,/first estimate/)
  assert.equal((await readMaterials(db,"u","b"))?.growth,null)
  assert.equal((await db.query("SELECT count(*)::int n FROM social_strategy_model_runs")).rows[0].n,5)
  await t.test("a new owner fact reaches every independent review before director comparison, with no approval",async()=>{
    const fact="სახელოსნო 4 თებერვალს იხსნება."
    const comment=fact+" სარეკლამო ბიუჯეტი 480 ლარია."
    const next=await withinStudio("u","a",()=>proposeStrategy(db,"u",{id:randomUUID(),brandId:"a",parentId:done.id,
      reason:"founderFeedback",comment}))
    assert.equal(next.payload.council?.clarification?.parentRevision,done.revision)
    assert.equal(next.payload.council?.clarification?.notes[0]?.source,"owner")
    assert.deepEqual(next.payload.basis,done.payload.basis)
    const revised:Parameters<typeof provider>[0]=[]
    const revisionSummary="გახსნამდე გავითვალისწინებთ ახალ ვადას."
    globalThis.fetch=provider(revised,{...mocks,social_strategy:()=>({...mocks.social_strategy(),revisionSummary})})
    await withinStudio("u","a",()=>runSocialStrategy(db,"u",next.id))
    assert.equal(revised.length,4)
    for(const call of revised.slice(0,3)){
      assert.ok(call.input.includes(fact))
      assert.doesNotMatch(call.input,/480 ლარია|previousProposal|recommended range|founderComment/)
      assert.match(call.instructions,/private planning context/)
    }
    const director=JSON.parse(revised[3]!.input)
    assert.equal(director.previousProposal.objective,plan.objective)
    assert.equal(director.founderComment,comment)
    assert.equal(director.council.clarification.previousDecision.spend,"recommended range")
    const view=await readStrategyView(db,"u","a")
    assert.equal(view.latest?.status,"proposed")
    assert.equal(view.latest?.payload.council?.decision?.revisionSummary,revisionSummary)
    assert.equal(view.active,null)
    assert.equal(view.latest?.payload.proposal?.weeklyBrief?.goal,"weekly goal")
    assert.equal((await db.query("SELECT status FROM social_strategies WHERE id=$1",[done.id])).rows[0].status,"proposed")
  })
  await t.test("a dialogue can request a brand consultation for exactly one revision",async()=>{
    const prior=(await readStrategyView(db,"u","a")).latest!
    const question="რებრენდინგს ვიწყებთ და გვინდა შევადაროთ ორი მიმართულება."
    const calls:Parameters<typeof provider>[0]=[]
    globalThis.fetch=provider(calls,{...mocks,
      strategic_director_dialogue:()=>({decision:"revise",reason:"businessPriority",brandConsultation:"rebrand",
        reply:"გადავხედავ მიმართულებას და შემოგთავაზებთ ახალ ვარიანტს.",brief:"დამკვეთი რებრენდინგს იწყებს. შევადაროთ ორი შესაძლო მიმართულება."}),
      social_strategy:()=>({...mocks.social_strategy(),revisionSummary:"შევადარეთ ორი მიმართულება."})})
    await withinStudio("u","a",async()=>{
      await startDirectorTurn(db,"u","a",prior,question)
      await runDirectorTurn(db,"u",prior.id)
      const revised=(await readStrategyView(db,"u","a")).latest!
      assert.equal(revised.status,"queued")
      assert.equal(revised.payload.council?.clarification?.brandConsultation,"rebrand")
      assert.doesNotMatch(JSON.stringify(revised.payload.conversation),/brandConsultation/)
      await runSocialStrategy(db,"u",revised.id)
      const ready=(await readStrategyView(db,"u","a")).latest!
      assert.equal(ready.status,"proposed")
      assert.deepEqual(ready.payload.council?.brand,mocks.brand_strategist())
      assert.deepEqual(calls.map(c=>c.text.format.name.replace(/^brand_/,"")),[
        "strategic_director_dialogue","independent_strategist","growth_strategist","independent_spend_review","brand_strategist","social_strategy"])
      assert.equal(JSON.parse(calls[4]!.input).brandConsultation,"rebrand")
      const routine=await proposeStrategy(db,"u",{id:randomUUID(),brandId:"a",parentId:ready.id,
        reason:"founderFeedback",comment:"გახსნის თარიღი ერთი კვირით გადაიწია."})
      assert.equal(routine.payload.council?.clarification?.brandConsultation,undefined)
      await runSocialStrategy(db,"u",routine.id)
      const latest=(await readStrategyView(db,"u","a")).latest!
      assert.equal(latest.status,"proposed")
      assert.equal(latest.payload.council?.brand,undefined)
      assert.equal(calls.length,10)
      assert.equal(calls.filter(c=>c.text.format.name==="brand_brand_strategist").length,1)
    })
  })
  await t.test("changing connections fences the proposal and independently checkpoints evidence for both direct Meta destinations", async () => {
    await db.query(`
      UPDATE social_provider_account_bindings SET connection_status='disconnected' WHERE brand_id='a';
      INSERT INTO facebook_spaces(space,owner_id,brand_id,page,ciphertext,iv,tag)
      VALUES (repeat('a',32)::bytea,'u','a','{"id":"12345","name":"Private name","businessId":"111","businessName":"Private company"}',
        'x'::bytea, repeat('b',12)::bytea,repeat('c',16)::bytea);
      INSERT INTO ig_trial_connections(owner_id,brand_id,page_id,account,ciphertext,iv,tag)
      VALUES ('u','a','12345','{"id":"78910","username":"privatehandle"}','x'::bytea,repeat('b',12)::bytea,repeat('c',16)::bytea);
      INSERT INTO facebook_posts(id,space,page,message,content_hash,status,claimed_at,published_at,post_id,result,measured_at)
      SELECT gen_random_uuid(),space,page,'private post',repeat('a',32)::bytea,'published',now(),now(),'12345_22',
        '{"reach":37,"views":null,"personal":"sensitive text"}',now() FROM facebook_spaces WHERE owner_id='u'`)
    await withinStudio("u","a",async()=>{
      const state=()=>readChannelStudy(db,"u","a")
      assert.equal((await state())?.status,"queued")
      await assert.rejects(()=>approveStrategy(db,"u","a",done.id,done.revision))
      const calls:BrandModelCall[]=[]
      const fake=channelReasoner(calls)
      const failOne: BrandReasoner=async <T,>(call:BrandModelCall)=>{
        if (call.step==="channel_research_instagram") throw Error("simulated interruption")
        return fake<T>(call)
      }
      await runChannelStudy(db,"u","a",failOne)
      assert.equal((await state())?.status,"failed")
      assert.equal((await state())?.reports.length,2)
      await retryChannelStudy(db,"u","a")
      await runChannelStudy(db,"u","a",fake)
      const ready=await state()
      assert.equal(ready?.status,"ready")
      assert.deepEqual(ready.active,["facebook","instagram"])
      assert.equal(calls.length,3)
      assert.match(JSON.stringify(calls.find(c=>c.step==="channel_research_facebook")?.input),/"reach":37/)
      assert.doesNotMatch(JSON.stringify(calls.find(c=>c.step==="channel_research_instagram")?.input),/"reach":37/)
      assert.doesNotMatch(JSON.stringify(calls),/privatehandle|Private name|private post|sensitive text/)
      await db.query("DELETE FROM ig_trial_connections WHERE brand_id='a'")
      assert.deepEqual((await state())?.active,["facebook"])
      assert.equal((await state())?.status,"queued")
    })
  })
})

test("paid market review excludes unvisited pages and is not repeated when audience work continues",async()=>{
  const peer={name:"local",price:"10 GEL",url:"https://other.ge/offer",offer:"test",contrast:"one"}
  const extra={...peer,name:"invented",url:"https://other.ge/unvisited"}
  const own={...peer,name:"same",url:"https://own.ge"}
  const result=verifiedPeers({local:[peer,extra,own],international:[peer]},["https://other.ge/offer?utm_source=openai",own.url],own.url)
  assert.deepEqual(result,{local:[peer],international:[]})
  const session:DiscoverySession={id:randomUUID(),brandId:"sample",ownerId:"owner",revision:1,
    status:"running",step:"sources",error:null,updatedAt:new Date().toISOString(),leaseUntil:null,
    payload:emptyDiscovery({notes:note,language:"ka",website:""})}
  let count=0
  const deps={reason:fixtureReasoner(),capture:async()=>[],correction:{key:"correction",text:"customer amendment",title:"owner",url:null,capturedAt:"2026-12-20T00:00:00Z"},
    market:async()=>{count++;return {...result,checkedAt:new Date().toISOString()}}}
  const source=await advanceDiscovery(session,deps)
  assert.equal(source.payload.sources.at(-1)?.key,"correction")
  const basis=await advanceDiscovery({...session,...source},deps)
  assert.equal(basis.payload.understanding?.name,understanding.name)
  const saved=await advanceDiscovery({...session,...basis},deps)
  assert.equal(saved.step,"audiences")
  assert.equal(saved.payload.marketReview?.local[0]?.name,"local")
  const next=await advanceDiscovery({...session,...saved},deps)
  assert.equal(next.step,"profiles")
  assert.equal(count,1)
})

test("single-network strategy is valid, other destinations and clipped decisions are rejected",()=>{
  const plan=strategyProposal()
  plan.channels=plan.channels.slice(0,1)
  plan.channels[0]!.action="continue"
  plan.reconnaissance=plan.reconnaissance.slice(0,1)
  assert.deepEqual(validateSchema(plan,operatingStrategySchema(["facebook"])),[])
  assert.deepEqual(validateStrategyProposal(plan,[],["facebook"]),[])
  assert.ok(validateStrategyProposal(plan,[],["instagram"]).length)
  const decision="ა".repeat(800)
  assert.ok(completeCouncilProse({decision}).length)
  assert.deepEqual(completeCouncilProse({decision:decision+"."}),[])
})
