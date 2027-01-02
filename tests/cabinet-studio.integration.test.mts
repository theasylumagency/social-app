import { advanceOrder } from "../src/infrastructure/postgres/order-queue"
import { runReelTick } from "../src/worker/reels"
import { getVisualCreditBalance } from "../src/infrastructure/postgres/visual-credit-store"
import sharp from "sharp"
import { photoResponse } from "../src/infrastructure/postgres/editor-photos"
import { sourcePresentation } from "../src/blueprints/social/brand-discovery/presentation"
import { channelReasoner, connectedFixture } from "./channel-study-fixture"
import { researchChannels, runChannelStudy } from "../src/infrastructure/postgres/channel-study"
import type { BrandModelCall } from "../src/infrastructure/models/brand-reasoning"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import test from "node:test"
import { Pool } from "pg"
import { currentWeek } from "../src/application/dashboard/model"
import { advanceWeeklyPlanning } from "../src/application/weekly-planning/advance"
import type { StudioSnapshot } from "../src/lib/brand/studio-model"
import { cabinetStudio } from "../src/infrastructure/postgres/cabinet-studio-store"
import { withinStudio } from "../src/infrastructure/postgres/studio-access"
import { claimDiscovery, finishDiscoveryStep, readBrandDossier } from "../src/infrastructure/postgres/brand-discovery-store"
import { provider } from "./short-study-fixture"
import { queueTeamRecheck, runWeeklyEditor } from "../src/infrastructure/postgres/weekly-editor-store"
import { directedPostReview } from "../src/blueprints/social/weekly-planning/post-editorial"
import type { PostsPayload } from "../src/blueprints/social/weekly-planning/posts"
import { runDirectorTurn } from "../src/infrastructure/postgres/director-conversation"
import { claimStrategy, readStrategyView } from "../src/infrastructure/postgres/social-strategy-store"
import { claimPlanningRun, finishPlanningStep } from "../src/infrastructure/postgres/weekly-planning-store"
import { claimWeeklyPosts, failWeeklyPosts, saveWeeklyPosts } from "../src/infrastructure/postgres/weekly-posts-store"
import { completeFixture, note, understanding } from "./brand-discovery-fixture"
import { strategyProposal } from "./social-strategy-fixture"
import { completePlanningFixture } from "./weekly-planning-fixture"
import { copyFixture, scheduleFixture } from "./weekly-posts-fixture"

for(const scenario of ["standard","rollback","replan"])test(
  scenario==="replan" ? "the closed beta can replan a completed order once without changing paid work" :
  (scenario==="rollback"?"independent rollback and re-run · ":"") + "paid cabinet studio requires explicit decisions from research to drafts, with checkout isolation and no publishing",
  { skip: !process.env.DATABASE_URL }, async t => {
  const rewind=scenario==="rollback", replan=scenario==="replan"
  const original = { OPENAI_API_KEY: process.env.OPENAI_API_KEY, BILLING_MODE: process.env.BILLING_MODE,
    SOCIAL_STUDIO_ENABLED: process.env.SOCIAL_STUDIO_ENABLED, UNDA_REEL_OWNER_ID:process.env.UNDA_REEL_OWNER_ID,
    GEMINI_API_KEY:process.env.GEMINI_API_KEY, UNDA_ACCESS_MODE:process.env.UNDA_ACCESS_MODE }
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  process.env.BILLING_MODE = "flitt-sandbox"
  process.env.SOCIAL_STUDIO_ENABLED = "true"
  if(replan)process.env.UNDA_ACCESS_MODE="closed-beta"
  delete process.env.OPENAI_API_KEY
  const admin = new Pool({ connectionString: process.env.DATABASE_URL })
  const schema = "test_studio_" + randomUUID().replaceAll("-", "")
  await admin.query("CREATE SCHEMA " + schema)
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, options: "-c search_path=" + schema })
  t.after(async () => { await pool.end(); await admin.query("DROP SCHEMA " + schema + " CASCADE"); await admin.end() })
  const path = new URL("../db/migrations/", import.meta.url)
  for (const file of (await readdir(path)).filter(s => s.endsWith(".sql")).sort())
    await pool.query(await readFile(new URL(file, path), "utf8"))
  await pool.query(`
    INSERT INTO auth_user(id,name,email,"emailVerified") VALUES ('u','User','u@example.test',true), ('v','Other','v@example.test',true);
    INSERT INTO workspaces(id,owner_user_id) VALUES ('w','u'), ('other','v');
    INSERT INTO brands(id,created_at,workspace_id) VALUES ('a','2026-01-02 12:34:56.123456+00','w'), ('b',now(),'w'), ('foreign',now(),'other');
    INSERT INTO brand_work_notes VALUES ('a','strategy','all','original strategy notes',now());
    INSERT INTO sandbox_checkouts(id,workspace_id,plan,period,amount,state,cycle_start,cycle_end,access_plan,access_period)
      VALUES ('c','w','studio','month',100,'approved',now(),now()+interval '1 month','studio','month'),
             ('d','other','studio','month',100,'approved',now(),now()+interval '1 month','studio','month');
  `)
  const website=replan?"https://rodo.ge/":"https://example.com/"
  await pool.query(`INSERT INTO brand_profiles(brand_id,name,website,notes,site_state)
    SELECT id,'Original '||id,CASE WHEN id='a' THEN $2 ELSE 'https://example.com/' END,$1,'existing' FROM brands`, [note,website])
  const profiles = async () => (await pool.query("SELECT * FROM brand_profiles ORDER BY brand_id")).rows
  const before = await profiles()
  // Record dispatches without executing any provider call. Worker fixtures
  // advance the same rows and use the same checkout scope as the studio.
  let dispatches = 0
  let afterResponse:(()=>Promise<void>)|undefined
  const request = (action: string, fields: Record<string, string | string[]> = {}, brand = "a", user = "u") => {
    const form = new FormData()
    form.set("action", "studio." + action)
    form.set("id", brand)
    for (const [key, values] of Object.entries(fields))
      for (const value of [values].flat()) form.append(key, value)
    return cabinetStudio(pool, user, form, job => { afterResponse=job; dispatches++ })
  }
  const snapshot = async (response: Response): Promise<StudioSnapshot> => {
    const body = await response.json()
    assert.equal(response.status, 200, body.message)
    assert.match(response.headers.get("cache-control") ?? "", /no-store/)
    assert.equal(body.week, currentWeek())
    assert.ok(body.token)
    return body
  }
  const read = async () => snapshot(await request("read"))
  const advance = async (action: string, view: StudioSnapshot, fields: Record<string, string | string[]> = {}) =>
    snapshot(await request(action, { expected: view.token, ...fields }))
  const cannotReplan = async (view: StudioSnapshot) => {
    assert.equal(view.canReplan,undefined)
    assert.equal((await request("replan",{expected:view.token})).status,409)
  }
  const start = { language: "ka" }

  const initial = await read()
  assert.deepEqual([initial.study, initial.strategy, initial.plan, initial.posts], [null, null, null, null])
  assert.equal((await request("start", start, "b")).status, 503)
  assert.equal((await pool.query("SELECT * FROM brand_discovery_sessions")).rowCount, 0)
  process.env.OPENAI_API_KEY = "test-only-studio-no-provider"
  assert.deepEqual(await read(), initial)
  assert.equal((await request("read", {}, "a", "v")).status, 403)
  assert.equal((await request("start", start, "foreign")).status, 403)
  await pool.query("UPDATE brand_profiles SET archived=true WHERE brand_id='b'")
  assert.equal((await request("start", start, "b")).status, 403)
  await pool.query("UPDATE brand_profiles SET archived=false WHERE brand_id='b'")
  assert.equal(dispatches, 0)

  assert.deepEqual(initial.intake?.active, [])
  assert.equal((await request("start", { ...start, expected:initial.token })).status, 409)
  await withinStudio("u","a",()=>connectedFixture(pool,"u","a"))
  await pool.query("UPDATE social_provider_account_bindings SET connection_status='disconnected' WHERE brand_id='a' AND channel='instagram'")
  const selected = await read()
  assert.deepEqual(selected.intake?.active, ["facebook"])
  assert.equal((await request("start", { ...start, expected:initial.token })).status, 409)
  assert.equal((await request("start", start)).status, 409)
  assert.equal(dispatches, 0)
  const selection = { ...start, expected:selected.token }
  const race = await Promise.all([request("start", selection), request("start", selection)])
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409])
  const queued = await snapshot(race.find(r => r.ok)!)
  assert.equal(queued.study?.status, "queued")
  assert.equal((await pool.query("SELECT * FROM brand_discovery_sessions")).rowCount, 1)
  assert.equal(dispatches, 1)
  const discovery = await withinStudio("u","a",()=>claimDiscovery(pool, "u", queued.study!.id))
  assert.ok(discovery)
  assert.equal(discovery.session.brandId, "a")
  assert.equal(discovery.session.payload.input.language, "ka")
  assert.equal(discovery.session.payload.input.website, website)
  assert.ok(discovery.session.payload.input.notes.includes(note))
  const research = await completeFixture(discovery.session)
  assert.equal(research.payload.paidResearch?.status, "queued")
  research.payload.paidResearch = await withinStudio("u","a",()=>researchChannels(pool,"u","a",research,channelReasoner()))
  research.payload.presentation=sourcePresentation(research.payload,discovery.session.revision,new Date().toISOString())
  assert.equal(await finishDiscoveryStep(pool, discovery.session, discovery.token, research.payload, "ready"), true)
  let ready = await read()
  assert.equal(ready.channelStudy?.status, "ready")
  assert.deepEqual(ready.channelStudy.active, ["facebook"])
  assert.deepEqual(ready.channelStudy.reports.map(report => report.connected), [true,false,false])
  assert.equal(ready.study?.summary, understanding.summary)
  assert.deepEqual(ready.study.goals.map(g => g.id), research.payload.goals.map(g => g.id))
  if(rewind){
    assert.equal(ready.undo,"study")
    const previous=ready
    assert.equal((await request("undo",{expected:ready.token,undo:"study"},"b")).status,409)
    const draft=await advance("undo",ready,{undo:"study"})
    assert.equal(draft.study?.status,"draft")
    assert.equal(draft.study.summary,"")
    assert.equal((await request("undo",{expected:previous.token,undo:"study"})).status,409)
    assert.equal(draft.archive?.length,1)
    assert.equal((await request("restore",{expected:draft.token,revision:"1"},"b")).status,409)
    const restored=await advance("restore",draft,{revision:String(draft.archive![0]!.revision)})
    assert.equal(restored.study?.presentation?.title,previous.study?.presentation?.title)
    assert.equal(restored.study?.status,"ready")
    assert.equal((await request("restore",{expected:draft.token,revision:"1"})).status,409)
    const empty=await advance("undo",restored,{undo:"study"})
    const started=await advance("start",empty,start)
    assert.ok(started.study)
    const again=await withinStudio("u","a",()=>claimDiscovery(pool,"u",started.study!.id))
    assert.ok(again)
    const replay=await completeFixture(again.session)
    replay.payload.paidResearch = await withinStudio("u","a",()=>researchChannels(pool,"u","a",replay,channelReasoner()))
    assert.equal(await finishDiscoveryStep(pool,again.session,again.token,replay.payload,"ready"),true)
    ready=await read()
    assert.ok(ready.study)
    assert.equal(ready.channelStudy?.status, "ready")
    assert.equal(dispatches,2)
    dispatches--
  }
  const goal = ready.study.goals.map(g => g.id)
  assert.equal((await request("confirm", { expected: queued.token, goal })).status, 409)
  assert.equal((await request("confirm", { expected: ready.token, goal: "missing-goal" })).status, 409)
  assert.equal(await readBrandDossier(pool, "u", "a"), null)
  const answer = ready.study.questions.map((_,i)=>i===0?"  პირველი პასუხი  ":"")
  assert.equal((await request("confirm",{expected:ready.token,goal,answer:[...answer,"extra"]})).status,409)
  const confirmed = await advance("confirm", ready, { goal, answer,correction:"დაზუსტება" })
  assert.equal(confirmed.study?.presentation?.title,ready.study.presentation?.title)
  assert.deepEqual(confirmed.study?.ownerResponses,[{question:ready.study.questions[0],answer:"პირველი პასუხი"},
    {question:"დამკვეთის დაზუსტება",answer:"დაზუსტება"}])
  assert.equal(confirmed.study?.status, "confirmed")
  assert.equal(confirmed.strategy, null)
  assert.equal(confirmed.channelStudy?.status, "queued")
  assert.equal(dispatches, 2)
  await pool.query("UPDATE social_provider_account_bindings SET connection_status='disconnected' WHERE brand_id='a'")
  assert.equal((await request("strategy",{expected:confirmed.token})).status,409)
  const calls:BrandModelCall[]=[]
  const assess = () => withinStudio("u","a",()=>runChannelStudy(pool,"u","a",channelReasoner(calls)))
  await Promise.all([assess(),assess()])
  const assessed = await read()
  assert.equal(assessed.channelStudy?.status, "ready")
  assert.deepEqual(assessed.channelStudy.active, [])
  assert.deepEqual(assessed.channelStudy.reports.map(report => report.connected),[false,false,false])
  assert.deepEqual(calls.map(call => call.step).sort(),["channel_research_facebook","channel_research_instagram","channel_research_linkedin"])
  assert.equal((await request("strategy",{expected:assessed.token})).status,409)
  await assess()
  assert.equal(calls.length,3)
  await pool.query("UPDATE social_provider_account_bindings SET connection_status='connected',connected_at=clock_timestamp() WHERE brand_id='a'")
  await assess()
  const connected = await read()
  assert.notEqual(connected.channelStudy?.key,assessed.channelStudy.key)
  assert.deepEqual(connected.channelStudy?.active,["facebook","instagram"])
  assert.equal((await request("strategy",{expected:assessed.token})).status,409)
  dispatches--
  assert.deepEqual((await readBrandDossier(pool, "u", "a"))?.payload.feedback.selectedGoalIds, goal)
  assert.deepEqual(await profiles(), before)
  assert.equal((await pool.query("SELECT count(*)::int n FROM brands")).rows[0].n, 3)
  assert.equal((await pool.query("SELECT created_at='2026-01-02 12:34:56.123456+00' AS preserved FROM brands WHERE id='a'")).rows[0].preserved, true)

  const strategy = await advance("strategy", connected)
  assert.equal(strategy.strategy?.status, "queued")
  assert.equal(dispatches, 2)
  const strategyId = strategy.strategy.id
  assert.equal(await claimStrategy(pool, "u", strategyId), null)
  assert.equal(await withinStudio("u", "b", () => claimStrategy(pool, "u", strategyId)), null)
  const claimed = await withinStudio("u", "a", () => claimStrategy(pool, "u", strategyId))
  assert.ok(claimed)
  const proposal = strategyProposal()
  await pool.query(`UPDATE social_strategies SET status='proposed',payload=$3,lease_token=NULL,lease_until=NULL,updated_at=now()
    WHERE id=$1 AND lease_token=$2`, [strategyId, claimed.token, { ...claimed.strategy.payload, sources: [], proposal }])
  let proposed = await read()
  assert.equal(proposed.strategy?.objective, proposal.objective)
  assert.equal((await request("week", { expected: proposed.token })).status, 409)
  const comment="ჩვენი სახელოსნო თებერვალში იხსნება."
  assert.ok(proposed.strategy.canTalk)
  for (const invalid of ["     ","ა".repeat(3001),[comment,comment]])
    assert.equal((await request("talk",{expected:proposed.token,comment:invalid})).status,400)
  assert.equal((await request("accept",{expected:proposed.token,comment})).status,400)
  assert.equal((await request("talk",{expected:proposed.token,comment},"a","v")).status,403)
  assert.equal((await request("talk",{expected:proposed.token,comment},"b")).status,409)
  assert.equal((await request("revise",{expected:proposed.token,comment})).status,409)
  const asks:Parameters<typeof provider>[0]=[]
  const previousFetch=globalThis.fetch
  t.after(()=>{globalThis.fetch=previousFetch})
  const explain={brandConsultation:null,decision:"answer",reply:"ცარიელ გვერდზე ჯერ არ მოვიზიდავდი ხალხს.",reason:null,brief:""}
  const clarify={...explain,decision:"clarify",reply:"როდის იხსნება სახელოსნო?"}
  const change={brandConsultation:null,decision:"revise",reply:"ახალი ვადა კვირის მიზანს ცვლის.",reason:"businessPriority",
    brief:"დამკვეთის მიერ დადასტურებული გახსნის თარიღი კვირის მიზანს ცვლის."}
  const talk=async (view:StudioSnapshot,question:string,response:typeof change|typeof explain|undefined)=>{
    const before=asks.length
    globalThis.fetch=provider(asks,{strategic_director_dialogue:()=>response})
    const pending=await advance("talk",view,{comment:question})
    assert.equal(pending.strategy?.conversation?.at(-1)?.status,"pending")
    assert.equal(pending.strategy?.id,view.strategy?.id)
    assert.equal((await request("talk",{expected:view.token,comment:question})).status,409)
    assert.equal((await request("accept",{expected:pending.token})).status,409)
    assert.equal((await request("undo",{expected:pending.token,undo:"strategy"})).status,409)
    const job=afterResponse!
    dispatches--
    await Promise.all([job(),withinStudio("u","a",()=>runDirectorTurn(pool,"u",view.strategy!.id))])
    assert.equal(asks.length,before+1)
    assert.equal(JSON.parse(asks[before]!.input).question,question)
    const result=await read()
    assert.equal(result.strategy?.conversation?.at(-1)?.status,response?"done":"failed")
    assert.equal(result.strategy?.conversation?.at(-1)?.reply,response?.reply)
    assert.ok(!JSON.stringify(result).includes(change.brief))
    return result
  }
  const failedReply=await talk(proposed,"რატომ?",undefined)
  assert.equal(failedReply.strategy?.id,strategyId)
  const answered=await talk(failedReply,"რატომ?",explain)
  assert.equal(answered.strategy?.conversation?.length,1)
  assert.equal(answered.strategy?.id,strategyId)
  assert.equal(answered.strategy?.status,"proposed")
  assert.equal(answered.strategy?.revision,proposed.strategy.revision)
  assert.equal(answered.strategy?.objective,proposal.objective)
  const clarifying=await talk(answered,"გახსნამდე თუ მოვასწრებთ?",clarify)
  assert.equal(clarifying.strategy?.id,strategyId)
  assert.equal(clarifying.strategy?.conversation?.at(-1)?.decision,"clarify")
  assert.equal((await pool.query("SELECT count(*)::int n FROM social_strategies WHERE brand_id='a'")).rows[0].n,1)
  assert.equal((await pool.query("SELECT count(*)::int n FROM social_strategy_model_runs WHERE strategy_id=$1",[strategyId])).rows[0].n,3)
  const revision=await talk(clarifying,comment,change)
  assert.equal(revision.strategy?.conversation?.at(-1)?.decision,"revise")
  assert.equal(revision.strategy?.conversation?.length,3)
  assert.equal(JSON.parse(asks.at(-1)!.input).conversation.at(-1).reply,clarify.reply)
  assert.equal(revision.strategy?.status,"queued")
  assert.equal(revision.strategy.clarification?.statement,comment)
  assert.equal(revision.strategy.clarification?.previous.objective,proposal.objective)
  assert.deepEqual(revision.study,proposed.study)
  assert.equal(revision.plan,null)
  assert.equal((await request("revise",{expected:proposed.token,comment})).status,409)
  assert.equal((await request("accept",{expected:proposed.token})).status,409)
  const revised=await withinStudio("u","a",()=>claimStrategy(pool,"u",revision.strategy!.id))
  assert.ok(revised)
  assert.equal(revised.strategy.payload.previousProposal?.objective,proposal.objective)
  assert.equal(revised.strategy.payload.reason,"founderFeedback")
  assert.equal(revised.strategy.payload.approvedAt,null)
  assert.equal(revised.strategy.payload.comment,comment)
  assert.equal(revised.strategy.payload.council?.clarification?.directorBrief,change.brief)
  assert.deepEqual(revised.strategy.payload.council?.clarification?.notes.map(n=>n.statement),["გახსნამდე თუ მოვასწრებთ?",comment])
  const brief={week:currentWeek(),goal:"მფლობელმა გადაწყვიტოს, ღირს თუ არა ოჯახში შემორჩენილი ნივთის აღდგენის განხილვა.",
    audience:"ნივთების მფლობელები",byChannel:[{channel:"facebook",audience:"კერძო კოლექციონერები"},
      {channel:"instagram",audience:"ძველი ნივთების მოყვარულები"}]}
  if(replan)proposal.weeklyBrief=brief
  await pool.query("UPDATE social_strategies SET status='proposed',payload=$2,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=$1",
    [revision.strategy.id,{...revised.strategy.payload,sources:[],proposal:{...proposal,objective:"Updated goal"}}])
  const review=await read()
  assert.equal(review.strategy?.status,"proposed")
  assert.equal(review.strategy.objective,"Updated goal")
  assert.equal((await request("week",{expected:review.token})).status,409)
  assert.equal(dispatches,3)
  dispatches--
  if(rewind){
    const restored=await advance("undo",review,{undo:"strategy"})
    assert.equal(restored.strategy?.id,proposed.strategy.id)
    assert.equal(restored.strategy?.status,"proposed")
    assert.equal(restored.strategy?.objective,proposal.objective)
    assert.equal(restored.strategy?.clarification,undefined)
    proposed=restored
    assert.equal(proposed.undo,"strategy")
    const old=await advance("undo",proposed,{undo:"strategy"})
    assert.equal(old.strategy,null)
    assert.equal(old.study?.status,"confirmed")
    const active=await advance("strategy",old)
    assert.ok(active.strategy)
    assert.notEqual(active.strategy.id,strategyId)
    const c=await withinStudio("u","a",()=>claimStrategy(pool,"u",active.strategy!.id))
    assert.ok(c)
    assert.equal(c.strategy.payload.previousProposal,null)
    await pool.query("UPDATE social_strategies SET status='proposed',payload=$2,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=$1",[active.strategy.id,{...c.strategy.payload,sources:[],proposal}])
    proposed=await read()
    assert.equal(dispatches,3)
    dispatches--
  } else proposed=review
  let accepted = await advance("accept", proposed)
  assert.equal(accepted.strategy?.status, "approved")
  assert.equal((await request("revise",{expected:accepted.token,comment})).status,409)
  assert.equal(accepted.plan, null)
  assert.equal(dispatches, 2)

  const activeId=accepted.strategy.id
  accepted=await talk(accepted,"როგორ გავზომავთ შედეგს?",explain)
  assert.equal(accepted.strategy?.id,activeId)
  assert.equal(accepted.strategy?.status,"approved")
  const replacement=await talk(accepted,"გახსნა ერთი თვით გადაიდო.",change)
  assert.equal(replacement.strategy?.status,"queued")
  const versions=await readStrategyView(pool,"u","a")
  assert.equal(versions.active?.id,activeId)
  assert.equal(versions.latest?.payload.reason,"businessPriority")
  assert.equal(versions.latest?.payload.approvedAt,null)
  assert.equal(versions.latest?.payload.conversation?.at(-1)?.decision,"revise")
  assert.equal(versions.active?.payload.conversation?.at(-1)?.decision,"answer")
  dispatches--
  await pool.query("UPDATE social_strategies SET status='failed',updated_at=clock_timestamp() WHERE id=$1",[replacement.strategy.id])
  accepted=await advance("undo",await read(),{undo:"strategy"})
  assert.equal(accepted.strategy?.status,"approved")
  assert.equal(accepted.strategy?.id,activeId)
  assert.equal(accepted.strategy?.conversation?.at(-1)?.decision,"answer")
  const priority = "ნივთის შეფასების პროცესი"
  const planning = await advance("week", accepted, { priority })
  assert.equal(planning.plan?.status, "queued")
  assert.equal(dispatches, 3)
  let runId = planning.plan.id
  assert.equal(await claimPlanningRun(pool, "u", runId), null)
  assert.equal(await withinStudio("u", "b", () => claimPlanningRun(pool, "u", runId)), null)
  const run = await withinStudio("u", "a", () => claimPlanningRun(pool, "u", runId))
  assert.ok(run)
  assert.equal(run.run.payload.priority, priority)
  assert.doesNotMatch(JSON.stringify(run.run.payload),/როგორ გავზომავთ შედეგს|გახსნამდე თუ მოვასწრებთ/)
  const focus={primaryAudienceKey:"a1",secondaryAudienceKeys:[],rationale:"ამ კვირაში მხოლოდ ძველი საათის განახლებაზე ვსაუბრობთ."}
  const plan = replan ? await advanceWeeklyPlanning(run.run,async<T,>()=>({focus} as T)) : await completePlanningFixture(run.run)
  const datedNote="ამ კვირაში მხოლოდ პირველი შეხვედრისთვის მოვემზადოთ."
  const singleUse="საწყისი ჩანაფიქრი ორივე გვერდზე ერთ დღეს განათავსეთ."
  const standing="ყოველთვის გამოიყენეთ ქართული დასახელებები."
  if(replan) {
    plan.payload.revisionNote=datedNote
    plan.payload.editorInstructions=[singleUse,standing]
  }
  assert.equal(await finishPlanningStep(pool, run.run, run.token, plan.payload, "ready"), true)
  let planned = await read()
  assert.equal(planned.plan?.status, "ready")
  if(replan){
    assert.equal(planned.plan.objective,brief.goal)
    await cannotReplan(planned)
  }
  else assert.ok(planned.plan.directions.length)
  assert.equal(planned.posts, null)
  assert.equal(dispatches, 3)

  if(rewind){
    assert.equal(planned.editor?.stage,"plan")
    assert.equal(planned.undo,"plan")
    const before=await advance("undo",planned,{undo:"plan"})
    assert.equal(before.plan,null)
    assert.equal(before.strategy?.status,"approved")
    assert.equal((await pool.query("SELECT 1 FROM weekly_briefs WHERE brand_id='a'")).rowCount,0)
    const again=await advance("week",before)
    assert.ok(again.plan)
    assert.notEqual(again.plan.id,runId)
    runId=again.plan.id
    const newRun=await withinStudio("u","a",()=>claimPlanningRun(pool,"u",runId))
    assert.ok(newRun)
    const finished=await completePlanningFixture(newRun.run)
    assert.ok(await finishPlanningStep(pool,newRun.run,newRun.token,finished.payload,"ready"))
    planned=await read()
    assert.equal(dispatches,4)
    dispatches--
  }
  const writing = await advance("posts", planned)
  assert.equal(writing.posts?.status, "queued")
  assert.equal(dispatches, 4)
  const claimPosts = () => withinStudio("u", "a", () => claimWeeklyPosts(pool, "u", runId))
  assert.equal(await claimWeeklyPosts(pool, "u", runId), null)
  assert.equal(await withinStudio("u", "b", () => claimWeeklyPosts(pool, "u", runId)), null)
  await pool.query("UPDATE sandbox_checkouts SET demo_refund_at=now() WHERE id='c'")
  assert.equal(await claimPosts(), null)
  await pool.query("UPDATE sandbox_checkouts SET demo_refund_at=NULL WHERE id='c'")
  const first = await claimPosts()
  assert.ok(first)
  await failWeeklyPosts(pool, runId, first.token)
  const failed = await read()
  assert.equal(failed.posts?.status, "failed")
  const resumed = await advance("retry", failed)
  assert.equal(resumed.posts?.status, "queued")
  assert.equal(dispatches, 5)
  let batch = await claimPosts()
  assert.ok(batch)
  if(rewind){
    assert.ok(await saveWeeklyPosts(pool,runId,batch.token,{...batch.batch.payload,outline:scheduleFixture()},"writing"))
    const paused=await read()
    assert.equal(paused.posts?.status,"review")
    assert.equal(paused.undo,"outline")
    assert.equal(paused.editor?.stage,"outline")
    assert.equal(paused.posts.presentation?.items[0]?.postKey,"p1")
    assert.equal(paused.posts?.presentation?.items.length,scheduleFixture().posts.flatMap(p=>p.channels).length)
    assert.deepEqual(paused.posts?.tasks,[])
    assert.deepEqual(paused.posts?.items,[])
    assert.deepEqual(paused.posts?.notes,[])
    assert.deepEqual(paused.posts?.decisions,[])
    assert.equal(paused.posts?.presentation?.goal,paused.plan?.objective)
    assert.equal(await claimPosts(),null)
    assert.equal((await request("write",{expected:resumed.token})).status,409)
    await advance("write",paused)
    batch=await claimPosts()
    assert.ok(batch)
  }
  const payload = { ...batch.batch.payload, outline: scheduleFixture(),
    copies: { p1: copyFixture(), p2: copyFixture(), p3: copyFixture() }, review: { summary: "შემოწმდა", issues: [] } }
  if(replan)for(const post of payload.outline.posts)post.directionKey="d1"
  if(rewind){
    payload.outline.posts[1]!.visual.source="client_original"
    payload.copies.p2.variants=payload.copies.p2.variants.slice(0,1)
    payload.outline.posts[1]!.channels=payload.outline.posts[1]!.channels.slice(0,1)
  }
  assert.equal(await saveWeeklyPosts(pool, runId, batch.token, payload, "ready"), true)
  delete process.env.OPENAI_API_KEY
  const finished = await read()
  assert.equal(finished.posts?.status, "ready")
  assert.equal(finished.posts.items.length, rewind?5:6)
  assert.equal(finished.posts.items[0]?.copy, copyFixture().variants[0]!.caption)
  if(rewind){
    process.env.OPENAI_API_KEY="test-only-studio-no-provider"
    assert.equal(finished.undo,"copy")
    const desk=await read()
    assert.equal(desk.editor?.stage,"copy")
    assert.equal(desk.editor?.writable,true)
    assert.equal(desk.posts?.items[0]?.caption,copyFixture().variants[0]?.caption)
    assert.equal(desk.posts?.items[0]?.visual,"")
    const raw=async()=>(await pool.query("SELECT payload FROM weekly_post_batches WHERE run_id=$1",[runId])).rows[0].payload
    const beforeDraft=await raw()
    const reason=(answers:unknown[])=>async<T,>()=>answers.shift() as T
    const answer={decision:"answer",reply:"ამ გადაწყვეტილების მიზეზი ჩანაწერში არ ჩანს.",duration:"once",instruction:"",assignments:[],directions:[]}
    const ask={comment:"რატომ შეიცვალა ჩანაფიქრი?",postKey:"p2"}
    assert.equal((await request("editor",{...ask,postKey:"p200",expected:desk.token})).status,409)
    assert.equal((await request("editor",{...ask,expected:desk.token},"b")).status,409)
    const thinking=await advance("editor",desk,ask)
    assert.equal(thinking.editor!.turns[0]?.status,"pending")
    assert.equal((await request("editor",{...ask,expected:desk.token})).status,409)
    assert.equal((await request("undo",{undo:"copy",expected:thinking.token})).status,409)
    const simulate=(answers:unknown[])=>withinStudio("u","a",()=>runWeeklyEditor(pool,"u",runId,reason(answers)))
    await Promise.all([simulate([answer]),simulate([answer])])
    const answered=await read()
    assert.equal(answered.editor!.turns[0]?.reply,answer.reply)
    assert.deepEqual(await raw(),beforeDraft)
    assert.deepEqual(answered.posts,desk.posts)
    await advance("editor",answered,{comment:"ტექსტი ცოტა შეამოკლე.",postKey:"p2"})
    const edit={...answer,decision:"change",reply:"გთავაზობ უფრო მოკლე ვარიანტს.",instruction:"მეორე პოსტის ტექსტი უფრო მოკლე იყოს.",
      assignments:[{postKey:"p2",fields:["caption"],brief:"აღწერისთვის დატოვე ერთი შეკითხვა."}]}
    const caption="რა ჩანს ფოტოზე?"
    await simulate([edit,{caption},{result:"pass",response:""}])
    const preview=await read()
    const turn=preview.editor!.turns.at(-1)!
    assert.equal(turn.action,"apply",JSON.stringify(turn))
    assert.equal(turn.preview?.[0]?.text,caption)
    assert.deepEqual(await raw(),beforeDraft)
    const changed=await advance("editor-apply",preview,{turnId:turn.id})
    const expected=structuredClone(beforeDraft)
    expected.copies.p2.variants[0].caption=caption
    assert.deepEqual(await raw(),expected)
    assert.equal(changed.editor!.turns.at(-1)?.action,"restore")
    assert.equal((await request("editor-apply",{turnId:turn.id,expected:preview.token})).status,409)
    const restored=await advance("editor-restore",changed,{turnId:turn.id})
    assert.deepEqual(await raw(),beforeDraft)
    assert.equal(restored.editor!.turns.at(-1)?.restored,true)
    const requestId=restored.editor!.requests.find(r=>r.postKeys.includes("p2") && r.photo)!.photo!.id
    const no={mode:"unavailable",requestId}
    assert.equal((await request("editor-material",{...no,requestId:"obsolete",expected:restored.token})).status,409)
    assert.equal((await request("editor-material",{...no,expected:restored.token},"b")).status,409)
    assert.equal((await request("editor-material",{...no,expected:restored.token},"a","v")).status,403)
    const sent=await advance("editor-material",restored,no)
    assert.equal(sent.editor?.turns.at(-1)?.question,"ფოტოები არ გვაქვს.")
    assert.deepEqual(sent.editor?.turns.at(-1)?.material?.postKeys,["p2"])
    assert.equal((await request("editor-material",{...no,expected:restored.token})).status,409)
    const simulateMaterial=()=>withinStudio("u","a",()=>runWeeklyEditor(pool,"u",runId,reason([{...answer,mediaPlan:"original"}]),
      async(_pool,_run,_id,material,req)=>({
        mode:material.mode,postKeys:material.postKeys,text:req.text,website:true,uploaded:0,
        images:[{page:"https://example.com/p/item",label:"საერთო ხედი"}],observation:"ფირფიტა არ ჩანს."
      })))
    await simulateMaterial()
    const considered=await read()
    const latest=considered.editor!.turns.at(-1)!
    assert.equal(latest.status,"done")
    assert.equal(considered.editor!.requests.find(r=>r.photo?.id===requestId)?.photo?.turnId,latest.id)
    assert.equal(latest.material?.sources?.[0]?.label,"საერთო ხედი")
    assert.deepEqual(await raw(),beforeDraft)
    assert.equal((await request("editor-texts",{expected:considered.token})).status,409)
    const acceptedCopy=await advance("editor-texts",considered,{approved:"yes"})
    const retracted=await advance("reopen",acceptedCopy)
    assert.deepEqual(await raw(),beforeDraft)
    assert.deepEqual(retracted.editor?.turns,acceptedCopy.editor?.turns)
    assert.equal(retracted.editor?.texts?.approved,0)
    assert.equal((await request("reopen",{expected:acceptedCopy.token})).status,409)
    assert.equal((await request("reopen",{expected:retracted.token})).status,409)
    assert.equal((await pool.query("SELECT 1 FROM visual_generations")).rowCount,0)
    assert.equal((await pool.query("SELECT 1 FROM visual_credit_ledger")).rowCount,0)
    const restoredSignoff=await advance("editor-texts",retracted,{approved:"yes"})
    assert.equal(restoredSignoff.editor?.texts?.approved,3)
    assert.equal(acceptedCopy.editor?.texts?.approved,3)
    assert.equal(acceptedCopy.editor?.texts?.waiting,1)
    assert.equal(acceptedCopy.editor?.texts?.available,0)
    assert.equal(acceptedCopy.posts?.approved,false)
    assert.equal(acceptedCopy.plan?.status,"ready")
    assert.equal((await request("editor-texts",{expected:considered.token,approved:"yes"})).status,409)
    assert.equal((await request("approve",{expected:acceptedCopy.token,approved:"yes"})).status,409)
    const image=await sharp({create:{width:100,height:144,channels:3,background:"#faed12"}}).png().toBuffer()
    const upload=new FormData()
    for(const [k,v] of Object.entries({action:"studio.editor-material",mode:"upload",requestId,id:"a",expected:restoredSignoff.token}))
      upload.set(k,v)
    upload.set("photo",new Blob([new Uint8Array(image)],{type:"image/png"}),"private-name.png")
    const sendImage=()=>cabinetStudio(pool,"u",upload,()=>{})
    assert.equal((await sendImage()).status,422)
    upload.set("rights","yes")
    assert.equal((await sendImage()).status,422)
    upload.set("analysis","yes")
    const uploaded=await snapshot(await sendImage())
    const photo=uploaded.editor?.turns.at(-1)?.material
    assert.equal(photo?.uploaded,1)
    assert.doesNotMatch(JSON.stringify(uploaded),/private-name|iVBORw0/)
    const params=new URL(photo!.thumbnails![0]!,"https://example.com").searchParams
    assert.equal((await photoResponse(pool,"v",params)).status,404)
    const originalPhoto=await photoResponse(pool,"u",params)
    assert.equal(originalPhoto.status,200)
    assert.equal(originalPhoto.headers.get("content-type"),"image/jpeg")
    let seen=false
    await withinStudio("u","a",()=>runWeeklyEditor(pool,"u",runId,async<T,>(call:BrandModelCall)=>{
      if(call.step==="material_review"){
        seen=!!call.materialJpeg
        return {observation:"ერთი ფერის ფონია."} as T
      }
      assert.match(JSON.stringify(call.input),/ერთი ფერის ფონია/)
      return {...answer,mediaPlan:"original"} as T
    }))
    assert.ok(seen)
    const response=await read()
    assert.equal(response.editor?.turns.at(-1)?.status,"done")
    assert.equal(response.editor?.texts?.waiting,1)
    assert.deepEqual(await raw(),beforeDraft)
    const back=await advance("undo",response,{undo:"copy"})
    assert.equal((await photoResponse(pool,"u",params)).status,404)
    assert.deepEqual(back.editor?.turns,[])
    assert.equal(back.posts?.status,"review")
    assert.equal(back.undo,"outline")
    assert.equal(await claimPosts(),null)
    assert.deepEqual((await pool.query("SELECT payload->'copies' copies FROM weekly_post_batches WHERE run_id=$1",[runId])).rows[0].copies,{})
    const reset=await advance("undo",back,{undo:"outline"})
    assert.equal(reset.posts,null)
    assert.equal(reset.plan?.id,runId)
    assert.equal((await request("undo",{expected:back.token,undo:"outline"})).status,409)
    assert.equal((await pool.query("SELECT count(*)::int n FROM weekly_planning_events WHERE run_id=$1 AND kind='studio-posts-reverted'",[runId])).rows[0].n,2)
  }
  assert.equal(dispatches, rewind ? 9 : 5)
  if(replan){
    process.env.OPENAI_API_KEY="test-only-studio-no-provider"
    process.env.UNDA_REEL_OWNER_ID="v"
    process.env.GEMINI_API_KEY="local-fixture"
    const shown=await read()
    assert.equal(shown.editor?.order?.state,"quote")
    assert.deepEqual(shown.editor.order.blocked,[])
    await cannotReplan(shown)
    const working=await advance("produce",shown,{approved:"yes",quoted:shown.editor.order.quoted})
    assert.equal(working.editor?.order?.state,"working")
    await cannotReplan(working)
    const content=await sharp({create:{width:1024,height:1280,channels:3,background:"#f7aa30"}}).webp().toBuffer()
    const image=async()=>({content,width:1024,height:1280,metadata:{},providerRequestId:null,providerAssetId:null,providerCostUsd:null})
    for(let i=0;i<4;i++)await runReelTick(pool,"v",{image})
    // Only active, approved standing preferences can cross editions.
    for(const [instruction,permanent] of [[singleUse,false],[standing,true]] as const) {
      await pool.query("INSERT INTO weekly_planning_events(run_id,kind,payload) VALUES($1,'weekly-editor',$2::jsonb)",
        [runId,{instruction,turn:{id:randomUUID(),question:instruction,stage:"plan",status:"done",applied:true,permanent}}])
    }
    const done=await read()
    assert.equal(done.editor?.order?.state,"done")
    assert.equal(done.editor.order.spent,3)
    assert.equal(done.editor.texts?.approved,3)
    assert.ok(done.posts)
    assert.equal(done.posts.approved,false)
    const orderedItems=done.posts.items
    assert.equal(done.canReplan,true)
    assert.ok(done.plan)
    const input={expected:done.token}
    assert.equal((await request("replan",input,"a","v")).status,403)
    assert.equal((await request("replan",input,"b")).status,409)
    assert.equal((await request("replan",{expected:working.token})).status,409)
    assert.equal((await request("replan",{expected:[done.token,done.token]})).status,409)
    assert.equal((await request("replan",{...input,priority:"replace the brief"})).status,409)
    assert.equal((await request("undo",{...input,undo:"copy"})).status,409)
    assert.equal((await request("reopen",input)).status,409)
    await pool.query("UPDATE sandbox_checkouts SET demo_refund_at=now() WHERE id='c'")
    assert.equal((await request("replan",input)).status,403)
    await pool.query("UPDATE sandbox_checkouts SET demo_refund_at=NULL WHERE id='c'")
    delete process.env.UNDA_ACCESS_MODE
    await cannotReplan(await read())
    process.env.UNDA_ACCESS_MODE="closed-beta"
    await pool.query("UPDATE brand_profiles SET website='https://rodo.ge.example.org/' WHERE brand_id='a'")
    await cannotReplan(await read())
    await pool.query("UPDATE brand_profiles SET website=$1 WHERE brand_id='a'",[website])

    // Only the active/superseded status of the old run may change. Compare
    // complete rows, including the original receipts, assets and ledger.
    const paidWork=async()=>({
      run:(await pool.query("SELECT to_jsonb(r)-'status' AS record FROM weekly_planning_runs r WHERE id=$1",[runId])).rows,
      strategy:(await pool.query("SELECT * FROM social_strategies ORDER BY id")).rows,
      brief:(await pool.query("SELECT * FROM weekly_briefs")).rows,
      posts:(await pool.query("SELECT * FROM weekly_post_batches ORDER BY run_id")).rows,
      orders:(await pool.query("SELECT * FROM weekly_planning_events WHERE kind IN ('studio-order','editor-texts') ORDER BY id")).rows,
      images:(await pool.query("SELECT * FROM visual_generations ORDER BY id")).rows,
      assets:(await pool.query("SELECT * FROM visual_assets ORDER BY generation_id")).rows,
      credits:(await pool.query("SELECT * FROM visual_credit_ledger ORDER BY id")).rows,
      balance:await getVisualCreditBalance(pool,{userId:"u",workspaceId:"w"})
    })
    const paid=await paidWork()
    // A private production change can invalidate the signed revision even
    // when the browser's public copy and approval receipts still match.
    await pool.query(`UPDATE weekly_post_batches
      SET payload=jsonb_set(payload,'{outline,posts,0,visual,description}','"changed"') WHERE run_id=$1`,[runId])
    assert.equal((await request("replan",{expected:(await read()).token})).status,409)
    await pool.query("UPDATE weekly_post_batches SET payload=$2 WHERE run_id=$1",[runId,paid.posts[0].payload])
    const count=dispatches
    const race=await Promise.all([request("replan",input),request("replan",input)])
    assert.deepEqual(race.map(r=>r.status).sort(),[200,409])
    const fresh=await snapshot(race.find(r=>r.ok)!)
    assert.equal((await request("replan",input)).status,409)
    assert.equal(dispatches,count+1)
    assert.equal(fresh.plan?.status,"queued")
    assert.notEqual(fresh.plan.id,runId)
    assert.equal(fresh.plan.version,done.plan.version+1)
    assert.equal(fresh.plan.objective,"")
    assert.deepEqual(fresh.study,done.study)
    assert.deepEqual(fresh.strategy,done.strategy)
    assert.equal(fresh.posts,null)
    assert.equal(fresh.previousOrder?.version,done.plan.version)
    assert.equal(fresh.previousOrder?.spent,done.editor.order.spent)
    assert.equal(fresh.previousOrder.posts.length,3)
    for(const post of fresh.previousOrder.posts){
      const items=orderedItems.filter(item=>item.title===post.title)
      assert.equal(post.date,items[0]?.date)
      assert.deepEqual(post.variants,items.map(({channel,caption,script,onScreenText,frames})=>({channel,caption,script,onScreenText,frames})))
      assert.deepEqual(post.media,done.editor.order.media.filter(item=>item.postKey===items[0]?.postKey))
    }
    await cannotReplan(fresh)
    assert.deepEqual((await pool.query("SELECT id,status FROM weekly_planning_runs ORDER BY version")).rows,
      [{id:runId,status:"superseded"},{id:fresh.plan.id,status:"queued"}])
    assert.deepEqual(await paidWork(),paid)
    const next=await withinStudio("u","a",()=>claimPlanningRun(pool,"u",fresh.plan!.id))
    assert.ok(next)
    const {payload}=next.run
    assert.equal(next.run.step,"objective")
    assert.equal(payload.socialStrategy?.id,activeId)
    assert.deepEqual(payload.socialStrategy?.payload.proposal?.weeklyBrief,{...brief,goal:""})
    assert.equal(payload.priority,"")
    assert.equal(payload.revisionNote,"")
    assert.deepEqual(payload.editorInstructions,[standing])
    assert.equal(payload.focus?.primaryAudienceKey,focus.primaryAudienceKey)
    assert.deepEqual(payload.focus?.secondaryAudienceKeys,focus.secondaryAudienceKeys)
    assert.ok(payload.focus?.rationale.trim())
    const transient=[priority,datedNote,singleUse,focus.rationale]
    for(const text of transient)assert.ok(!JSON.stringify(payload).includes(text))
    assert.equal(payload.previousVersion,null)
    assert.equal(payload.plan,null)
    assert.equal(payload.cadence,undefined)
    assert.ok(!JSON.stringify(payload).includes(comment))
    const weeklyGoal="მფლობელს გაუჩნდეს კონკრეტული წარმოდგენა თავისი ნივთის აღდგენის შესაძლებლობაზე."
    const result=await advanceWeeklyPlanning(next.run,async<T,>(call:BrandModelCall)=>{
      assert.equal(call.version,"director-week-replan-v1")
      const input=JSON.stringify(call.input)
      assert.deepEqual(JSON.parse(input).ownerClarifications,
        revised.strategy.payload.council?.clarification?.notes.map(({receivedAt,statement})=>({receivedAt,statement})))
      for(const privateText of [...transient,brief.goal,"როგორ გავზომავთ შედეგს?",change.brief,copyFixture().variants[0]!.caption])
        assert.ok(!input.includes(JSON.stringify(privateText)))
      assert.deepEqual(call.validate?.({weeklyGoal}),[])
      return {weeklyGoal} as T
    })
    assert.equal(result.step,"ready")
    assert.deepEqual(result.payload.focus,payload.focus)
    for(const text of transient)assert.ok(!JSON.stringify(result.payload).includes(text))
    assert.deepEqual(result.payload.socialStrategy?.payload.proposal?.weeklyBrief,{...brief,goal:weeklyGoal})
    assert.ok(!JSON.stringify(result.payload).includes(comment))
    assert.ok(await finishPlanningStep(pool,next.run,next.token,result.payload,result.step))
    const ready=await read()
    assert.equal(ready.plan?.objective,weeklyGoal)
    assert.equal(ready.posts,null)
    assert.equal(ready.editor?.order,undefined)
    assert.deepEqual(ready.previousOrder,fresh.previousOrder)
    await cannotReplan(ready)
    assert.deepEqual(await paidWork(),paid)
    for(const table of ["reel_jobs","weekly_video_production","weekly_post_assets"])
      assert.equal((await pool.query("SELECT 1 FROM "+table)).rowCount,0,table)
    const restored=await advance("undo",ready,{undo:"plan"})
    assert.deepEqual(restored.plan,done.plan)
    assert.deepEqual(restored.posts,done.posts)
    assert.deepEqual(restored.editor?.order,done.editor.order)
    assert.equal(restored.previousOrder,undefined)
    assert.equal((await request("replan",input)).status,409)
    assert.deepEqual(await paidWork(),paid)
  }
  if(scenario==="standard")await t.test("two blocked copies return to the team exactly once, independently of the other seven",async sub=>{
    process.env.OPENAI_API_KEY="test-only-studio-no-provider"
    const view=await read()
    assert.equal((await request("editor-recheck",{expected:view.token})).status,409)
    await advance("posts",await advance("undo",view,{undo:"outline"}))
    const batch=await claimPosts()
    assert.ok(batch)
    const outline=scheduleFixture()
    const keys=Array.from({length:9},(_,i)=>"p"+(i+1))
    const expected=["p4","p8"]
    outline.posts=keys.map((_,i)=>{
      const post=scheduleFixture().posts[i%3]!
      return {...post,dayOffset:i%7,title:post.title+" · "+(i+1),channels:[post.channels[i%2]!]}
    })
    const copies=Object.fromEntries(keys.map((key,i)=>[key,{variants:[{...copyFixture().variants[i%2]!,caption:"შეფასების მაგალითი "+(i+1)}]}]))
    const review=directedPostReview({summary:"გადასამოწმებელია ორი საკითხი",posts:keys.map((postKey,i)=>({
      postKey,issues:expected.includes(postKey)?[{kind:postKey==="p4"?"commission":"fact",observedText:copies[postKey]!.variants[0]!.caption,
        repairInstruction:"შიდა მითითება "+(i+1),basis:"შიდა საფუძველი"}]:[]
    }))})
    assert.ok(await saveWeeklyPosts(pool,runId,batch.token,{...batch.batch.payload,outline},"writing"))
    const prepare=async()=>{
      await advance("write",await read())
      const writing=await claimPosts()
      assert.ok(writing)
      assert.ok(await saveWeeklyPosts(pool,runId,writing.token,{...writing.batch.payload,copies,review,repairs:1},"ready"))
    }
    const raw=async()=>(await pool.query<{payload:PostsPayload}>("SELECT payload FROM weekly_post_batches WHERE run_id=$1",[runId])).rows[0]!.payload
    const enqueue=()=>withinStudio("u","a",()=>queueTeamRecheck(pool,"u",runId))
    await prepare()
    const before=await raw()
    const ready=await read()
    assert.equal(ready.editor?.recheck?.state,"available")
    assert.equal(ready.editor?.recheck?.canStart,true)
    assert.equal(ready.editor?.texts?.available,7)
    assert.equal((await request("editor-recheck",{expected:ready.token},"b")).status,409)
    assert.equal((await request("editor-recheck",{expected:ready.token},"a","v")).status,403)
    const count=dispatches
    const pending=await advance("editor-recheck",ready)
    assert.equal(dispatches,count+1)
    assert.equal(pending.editor?.turns.at(-1)?.team,true)
    assert.equal(pending.editor?.turns.at(-1)?.status,"pending")
    assert.equal(pending.editor?.recheck?.state,"pending")
    assert.deepEqual(pending.editor?.recheck?.keys,expected)
    assert.equal((await request("editor-recheck",{expected:ready.token})).status,409)
    assert.equal((await request("editor-recheck",{expected:pending.token})).status,409)
    assert.equal((await request("undo",{expected:pending.token,undo:"copy"})).status,409)
    assert.deepEqual(await raw(),before)
    const calls:string[][]=[]
    const prior:unknown[]=[]
    const candidate=structuredClone(before.copies.p8!)
    candidate.variants[0]!.caption="მხოლოდ ავტორს გადაცემული მონახაზი"
    const feedback={p8:{copy:candidate,review:directedPostReview({summary:"დახურული შეფასება",posts:[{
      postKey:"p8",issues:[{kind:"fact",observedText:candidate.variants[0]!.caption,
        basis:"დახურული დასაბუთება",repairInstruction:"დახურული შენიშვნა ავტორს"}]
    }]})}}
    const privateText=/მხოლოდ ავტორს|დახურული (?:შეფასება|დასაბუთება|შენიშვნა)/
    const complete=(mode:"pass"|"partial"|"outside"="pass")=>withinStudio("u","a",()=>runWeeklyEditor(pool,"u",runId,undefined,undefined,
      async(_run,original,requested,_reason,previous={})=>{
        calls.push([...requested])
        prior.push(structuredClone(previous))
        const payload=structuredClone(original)
        const partial=mode==="partial"
        const resolved=partial?requested.filter(key=>key!=="p8"):requested
        for(const key of resolved)payload.copies[key]!.variants[0]!.caption+=" გადასინჯულია."
        if(mode==="outside")payload.copies.p2!.variants[0]!.caption="არასანქცირებული ცვლილება"
        payload.review!.issues=payload.review!.issues.filter(i=>!resolved.includes(i.postKey))
        for(const post of payload.review!.editorial!.posts)if(resolved.includes(post.postKey))post.issues=[]
        const unresolved=partial?[{key:"p8",reason:"ფაქტი წყაროებით ვერ დავადასტურეთ.",question:"რომელი მოდელია ფოტოზე?"}]:[]
        return {payload,resolved,unresolved,failed:[],...(partial?{feedback:structuredClone(feedback)}:{})}
      }))
    await Promise.all([complete(),complete()])
    assert.deepEqual(calls,[expected])
    const checked=await read()
    const turn=checked.editor!.turns.at(-1)!
    assert.equal(turn.status,"done")
    assert.equal(turn.action,"restore")
    assert.equal(checked.editor?.recheck?.state,"done")
    assert.deepEqual(checked.editor?.recheck?.resolved,expected)
    assert.deepEqual(turn.teamBefore,{p4:before.copies.p4,p8:before.copies.p8})
    assert.doesNotMatch(JSON.stringify(checked),/შიდა მითითება|შიდა საფუძველი/)
    assert.equal(checked.editor?.texts?.available,9)
    assert.equal(checked.editor?.texts?.approved,0)
    assert.equal(checked.plan?.status,"ready")
    assert.equal(checked.posts?.approved,false)
    const revised=await raw()
    assert.deepEqual(revised.outline,before.outline)
    for(const key of keys){
      if(expected.includes(key))assert.notDeepEqual(revised.copies[key],before.copies[key])
      else assert.deepEqual(revised.copies[key],before.copies[key])
    }
    assert.equal(await enqueue(),false)
    const restored=await advance("editor-restore",checked,{turnId:turn.id})
    assert.deepEqual(await raw(),before)
    assert.equal(restored.editor?.texts?.available,7)
    assert.equal(restored.editor?.turns.at(-1)?.teamBefore,undefined)
    assert.equal((await request("editor-restore",{expected:checked.token,turnId:turn.id})).status,409)
    // The next writing cycle gets a new assignment. A repeated worker or
    // refresh must never issue the same paid assignment a second time.
    await advance("undo",restored,{undo:"copy"})
    await prepare()
    assert.deepEqual((await Promise.all([enqueue(),enqueue()])).sort(),[false,true])
    assert.equal((await read()).editor?.recheck?.state,"pending")
    await complete("partial")
    const partial=await read()
    assert.deepEqual(calls,[expected,expected])
    assert.deepEqual(partial.editor?.recheck?.resolved,["p4"])
    assert.deepEqual(partial.editor?.turns.at(-1)?.teamBefore,{p4:before.copies.p4})
    assert.equal(partial.editor?.recheck?.unresolved[0]?.question,"რომელი მოდელია ფოტოზე?")
    assert.equal(partial.editor?.texts?.available,8)
    assert.equal(partial.editor?.texts?.approved,0)
    assert.equal(partial.posts?.approved,false)
    const held=await raw()
    assert.deepEqual(held.copies.p8,before.copies.p8)
    assert.doesNotMatch(JSON.stringify([partial,held]),privateText)
    assert.equal(await enqueue(),false)
    // A rejected variation is private context for the affected author, never
    // client copy. A retry that resolves nothing must preserve the whole week.
    const retry=await advance("editor-recheck",partial)
    assert.deepEqual(retry.editor?.recheck?.keys,["p8"])
    assert.doesNotMatch(JSON.stringify(retry),privateText)
    await complete("partial")
    assert.deepEqual(calls,[expected,expected,["p8"]])
    assert.deepEqual(prior,[{},{},feedback])
    assert.deepEqual(await raw(),held)
    const stillHeld=await read()
    assert.deepEqual(stillHeld.editor?.recheck?.resolved,[])
    assert.equal(stillHeld.editor?.texts?.available,8)
    assert.doesNotMatch(JSON.stringify(stillHeld),privateText)
    assert.deepEqual(stillHeld.editor?.turns.find(t=>t.teamCheck?.resolved.includes("p4"))?.teamBefore,{p4:before.copies.p4})
    await advance("editor-recheck",stillHeld)
    await complete()
    const finished=await read()
    assert.deepEqual(finished.editor?.recheck?.keys,["p8"])
    assert.deepEqual(finished.editor?.recheck?.resolved,["p8"])
    assert.deepEqual(finished.editor?.turns.at(-1)?.teamCarried,["p4"])
    assert.deepEqual(finished.editor?.turns.at(-1)?.teamBefore,{p4:before.copies.p4,p8:before.copies.p8})
    assert.equal(finished.editor?.texts?.available,9)
    assert.equal(finished.editor?.texts?.approved,0)
    assert.doesNotMatch(JSON.stringify(finished),privateText)
    await advance("undo",finished,{undo:"copy"})
    await prepare()
    const safe=await raw()
    assert.equal(await enqueue(),true)
    await complete("outside")
    assert.deepEqual(calls.at(-1),expected)
    assert.deepEqual(prior.at(-1),{})
    assert.equal((await read()).editor?.turns.at(-1)?.status,"failed")
    assert.deepEqual(await raw(),safe)
    assert.equal(await enqueue(),false)
    await advance("editor-recheck",await read())
    await complete()
    await sub.test("a specific quote orders the week once, manages all holds and cannot publish",async()=>{
      const access={userId:"u",workspaceId:"w"}
      const shown=await read()
      const quote=shown.editor?.order
      assert.ok(quote)
      assert.deepEqual(quote.blocked,[])
      assert.equal(quote.total,9)
      assert.equal(quote.balance,600)
      assert.equal((await pool.query("SELECT 1 FROM visual_credit_ledger")).rowCount,0)
      const input={expected:shown.token,approved:"yes",quoted:quote.quoted}
      assert.equal((await request("produce",{...input,quoted:"other"})).status,409)
      assert.equal((await request("produce",{...input,approved:""})).status,409)
      assert.equal((await request("produce",input,"a","v")).status,403)
      const race=await Promise.all([request("produce",input),request("produce",input)])
      assert.deepEqual(race.map(r=>r.status).sort(),[200,409])
      const receipt=await snapshot(race.find(r=>r.ok)!)
      assert.equal(receipt.editor?.texts?.approved,9)
      assert.equal(receipt.editor?.order?.state,"working")
      assert.equal(receipt.undo,undefined)
      assert.equal(receipt.posts?.approved,false)
      assert.equal((await request("reopen",{expected:receipt.token})).status,409)
      assert.equal((await request("undo",{expected:receipt.token,undo:"copy"})).status,409)
      assert.equal((await request("produce",input)).status,409)
      assert.deepEqual(await getVisualCreditBalance(pool,access),{remainingCredits:600,reservedCredits:9,availableCredits:591})
      const sample=await sharp({create:{width:1024,height:1280,channels:3,background:"#f7aa30"}}).webp().toBuffer()
      // The deployed private worker has a different pilot owner than this
      // customer. Neither a standalone operator nor another submission runs.
      process.env.UNDA_REEL_OWNER_ID="v"
      process.env.GEMINI_API_KEY="local-fixture"
      process.env.OPENAI_API_KEY="local-fixture"
      await pool.query(`INSERT INTO visual_generations(id,request_id,workspace_id,brand_id,request_fingerprint,prompt,
        model,quality,aspect_ratio,request_kind,status,created_at,metadata)
        VALUES ($1,$1,'other','foreign','ordinary','unrelated','mock','low','1:1','generate','pending',now()-interval '1 hour','{}'),
          ($2,$2,'other','foreign','other','unrelated','mock','low','1:1','generate','pending',now(),$3)`,
        [randomUUID(),randomUUID(),{orderId:randomUUID()}])
      let rendered=0
      const render=async()=>{
        if(++rendered===4)throw Error("Unavailable")
        return {content:sample,width:1024,height:1280,metadata:{},providerRequestId:null,providerAssetId:null,providerCostUsd:null}
      }
      const tick=()=>runReelTick(pool,"v",{image:render})
      await tick()
      assert.equal(rendered,2)
      // Simulate a process exit between dispatch and settlement. Resume the
      // unstarted image, fail the expired paid lease without resubmitting.
      await Promise.all([advanceOrder(pool),advanceOrder(pool)])
      const jobs=(await pool.query("SELECT id FROM visual_generations WHERE workspace_id='w' AND status='pending'")).rows
      assert.equal(jobs.length,2)
      await pool.query(`UPDATE visual_generations SET started_at=now()-interval '11 minutes',
        lease_token=$1,lease_until=now()-interval '1 minute' WHERE id=$2`,[randomUUID(),jobs[0].id])
      for(let i=0;i<7;i++)await Promise.all([tick(),tick()])
      assert.equal(rendered,8)
      assert.equal((await pool.query("SELECT 1 FROM visual_generations WHERE workspace_id='other' AND status='pending' AND started_at IS NULL")).rowCount,2)
      assert.equal((await pool.query("SELECT 1 FROM visual_generations WHERE workspace_id='w'")).rowCount,9)
      const outcome=await read()
      assert.equal(outcome.editor?.order?.spent,7)
      assert.equal(outcome.editor?.order?.media.length,7)
      assert.equal(outcome.editor?.order?.state,"partial")
      await cannotReplan(outcome)
      assert.deepEqual(await getVisualCreditBalance(pool,access),{remainingCredits:593,reservedCredits:0,availableCredits:593})
      assert.equal((await pool.query("SELECT 1 FROM reel_jobs")).rowCount,0)
    })
  })
  assert.equal((await snapshot(await request("read", {}, "b"))).study, null)
  assert.deepEqual(await profiles(), before)
  assert.equal((await pool.query("SELECT body FROM brand_work_notes")).rows[0].body, "original strategy notes")
  for (const table of ["workspace_subscriptions", "brand_discovery_model_runs", "social_content_schedules", "social_publication_inputs"])
    assert.equal((await pool.query("SELECT 1 FROM " + table)).rowCount, 0, table)
  await pool.query("UPDATE sandbox_checkouts SET demo_refund_at=now() WHERE id='c'")
  process.env.OPENAI_API_KEY = "test-only-studio-no-provider"
  assert.equal((await request("read")).status, 403)
  assert.equal((await request("start", start, "b")).status, 403)
})
