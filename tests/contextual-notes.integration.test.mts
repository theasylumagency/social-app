import assert from "node:assert/strict"
import test from "node:test"
import { randomUUID } from "node:crypto"
import { readFile, readdir } from "node:fs/promises"
import { Pool } from "pg"
import { subscribeFixture, strategicBrandFixture } from "./strategic-integration-fixture"
import { ensurePersonalWorkspace } from "../src/infrastructure/postgres/workspace-store"
import { beginWeeklyPlanning, claimPlanningRun, finishPlanningStep, readPlanningView } from "../src/infrastructure/postgres/weekly-planning-store"
import { completePlanningFixture } from "./weekly-planning-fixture"
import { copyFixture, scheduleFixture } from "./weekly-posts-fixture"
import { currentWeek } from "../src/application/dashboard/model"
import { applyNote, listNotes, resolveNote, submitNote } from "../src/infrastructure/postgres/contextual-notes-store"
import { readBrandDossier } from "../src/infrastructure/postgres/brand-discovery-store"
import { withinFreeStudy } from "../src/infrastructure/postgres/studio-access"
import { readOwnerInsights, readWeekEvidence, saveOwnerInsights, saveWeekEvidence } from "../src/infrastructure/postgres/social-strategy-store"
import { targetHash, type Interpretation, type NoteContext } from "../src/application/contextual-notes/model"
import type { BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { emptyPosts } from "../src/blueprints/social/weekly-planning/posts"
import { listChannelPolicies, listOperatingRules } from "../src/infrastructure/postgres/operating-policy-store"

test("notes persist with tenant isolation, idempotent execution, review, conflict checks and rollback", { skip: !process.env.DATABASE_URL }, async t => {
  const admin = new Pool({ connectionString: process.env.DATABASE_URL })
  const schema = `notes_test_${randomUUID().replaceAll("-", "")}`
  await admin.query(`CREATE SCHEMA "${schema}"`)
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, options: `-c search_path=${schema}` })
  t.after(async () => { await pool.end(); await admin.query(`DROP SCHEMA "${schema}" CASCADE`); await admin.end() })
  for (const file of (await readdir(new URL("../db/migrations/", import.meta.url))).filter(f => f.endsWith(".sql")).sort()) await pool.query(await readFile(new URL(`../db/migrations/${file}`, import.meta.url), "utf8"))
  for (const id of ["owner", "other"]) { await pool.query('INSERT INTO auth_user(id,name,email,"emailVerified") VALUES($1,$1,$2,true)', [id, `${id}@example.test`]); await ensurePersonalWorkspace(pool, id); await subscribeFixture(pool, id) }
  const brandId = await strategicBrandFixture(pool)
  const run = await beginWeeklyPlanning(pool, "owner", { id: randomUUID(), brandId, week: currentWeek(), priority: "" })
  const claim = (await claimPlanningRun(pool, "owner", run.id))!
  const ready = await completePlanningFixture(claim.run)
  await finishPlanningStep(pool, claim.run, claim.token, ready.payload, "ready")
  const payload = { ...emptyPosts(), outline: scheduleFixture(), copies: { p1: copyFixture(), p2: copyFixture(), p3: copyFixture() }, review: { summary: "შემოწმებულია", issues: [] } }
  await pool.query("UPDATE weekly_post_batches SET status='ready',step='ready',payload=$2::jsonb WHERE run_id=$1", [run.id, JSON.stringify(payload)])
  const postTargetData = { postKey: "p1", channel: "facebook", title: payload.outline!.posts[0]!.title }
  const context: NoteContext = { brandId, section: "content", week: currentWeek(), postKey: "p1", channel: "facebook", runId: run.id, postVersion: (await readPlanningView(pool, "owner", brandId, currentWeek())).posts!.updatedAt, target: { type: "post", id: "p1:facebook", label: payload.outline!.posts[0]!.title, version: (await readPlanningView(pool, "owner", brandId, currentWeek())).posts!.updatedAt, hash: targetHash(postTargetData), data: postTargetData } }
  const interpretation: Interpretation = { statements: [{ quote: "მოკლე.", meaning: "მხოლოდ ამ პოსტის ტექსტის შემოკლება", kind: "draft_correction", scope: "post", actionable: true }], response: "არჩეულ ტექსტს განვიხილავ.", clarification: "", action: "revise_post", instruction: "შეამოკლე მხოლოდ არჩეული პოსტის Facebook-ის ტექსტი.", ambiguous: false }
  const newCopy = copyFixture(); newCopy.variants[0]!.caption = "გამოგვიგზავნეთ დაზიანების ფოტო შეფასებისთვის."
  let calls = 0
  const reason: BrandReasoner = async <T,>(call: { step: string }) => { calls++; return (call.step === "contextual_notes" ? interpretation : newCopy) as T }
  const input = { id: randomUUID(), text: "მოკლე.", source: "text" as const, context }
  await assert.rejects(() => submitNote(pool, "other", input, reason))
  const forgedData = { ...postTargetData, title: "სერვერისგან განსხვავებული, თვითშეთანხმებული სათაური" }
  const forgedContext: NoteContext = { ...context, target: { ...context.target!, data: forgedData, hash: targetHash(forgedData) } }
  const forged = await submitNote(pool, "owner", { ...input, id: randomUUID(), context: forgedContext }, reason)
  assert.equal(forged.status, "failed")
  assert.match(forged.message, /არჩეული ობიექტი შეიცვალა/)
  assert.equal(calls, 0, "canonical stale-target rejection happens before model execution")
  const applied = await submitNote(pool, "owner", input, reason)
  assert.equal(applied.status, "applied", applied.message)
  assert.equal(applied.canUndo, true)
  assert.equal((await submitNote(pool, "owner", input, reason)).id, applied.id)
  assert.equal(calls, 2, "duplicate submission never calls model again")
  await assert.rejects(() => applyNote(pool, "other", applied.id, true))
  await assert.rejects(() => listNotes(pool, "other", context))
  let posts = (await readPlanningView(pool, "owner", brandId, currentWeek())).posts!
  assert.equal(posts.step, "review")
  assert.equal(posts.status, "queued")
  assert.equal(posts.payload.copies.p1!.variants[0]!.caption, newCopy.variants[0]!.caption)
  assert.deepEqual(posts.payload.copies.p1!.variants[1], payload.copies.p1.variants[1], "other channel preserved")
  assert.deepEqual(posts.payload.copies.p2, payload.copies.p2, "other post preserved")
  assert.equal((await resolveNote(pool, "owner", applied.id, "undo")).status, "reverted")
  assert.equal((await resolveNote(pool, "owner", applied.id, "undo")).status, "reverted", "undo is idempotent")
  posts = (await readPlanningView(pool, "owner", brandId, currentWeek())).posts!
  assert.deepEqual(posts.payload.copies.p1, payload.copies.p1)
  context.postVersion = posts.updatedAt
  context.target!.version = posts.updatedAt
  await pool.query("UPDATE weekly_post_batches SET status='ready',step='ready' WHERE run_id=$1", [run.id])
  const second = await submitNote(pool, "owner", { ...input, id: randomUUID() }, reason)
  await pool.query("UPDATE weekly_post_batches SET payload=jsonb_set(payload,'{copies,p1,variants,0,caption}', '\"Later manual edit\"'::jsonb) WHERE run_id=$1", [run.id])
  await assert.rejects(() => resolveNote(pool, "owner", second.id, "undo"), /მოგვიანებით შეიცვალა/)

  const brandContext: NoteContext = { ...context, section: "brand", postKey: null, channel: null, runId: null, postVersion: null, target: null }
  const before = await readBrandDossier(pool, "owner", brandId)
  const brandMeaning: Interpretation = { ...interpretation, action: "revise_brand", statements: [{ quote: "ახალი ოფისი გვაქვს.", meaning: "ახალი ოფისი", kind: "fact", scope: "brand", actionable: true }], instruction: "ბრენდს ახალი ოფისი აქვს თბილისში." }
  const brandReason: BrandReasoner = async <T,>() => brandMeaning as T
  const proposed = await submitNote(pool, "owner", { id: randomUUID(), text: "ახალი ოფისი გვაქვს.", source: "voice", context: brandContext }, brandReason)
  assert.equal(proposed.status, "proposed")
  await assert.rejects(() => applyNote(pool, "owner", proposed.id, false))
  const draft = await applyNote(pool, "owner", proposed.id, true)
  assert.equal(draft.status, "applied")
  assert.match(draft.targetUrl!, /^\/onboarding\?brand=/)
  assert.deepEqual(await readBrandDossier(pool, "owner", brandId), before, "preparing a draft never changes confirmed brand knowledge")
  assert.equal((await resolveNote(pool, "owner", draft.id, "undo")).status, "reverted")

  const weekMeaning: Interpretation = { ...interpretation, action: "revise_plan", instruction: "ამ კვირაში ვიდეოს გადაღება შეუძლებელია. თავიდან შეაფასე მიზნის მიღწევის სხვა გზები.", statements: [{ quote: "ამ კვირაში ვიდეოს ვერ გადავიღებთ.", meaning: "მხოლოდ ამ კვირის საწარმოო შეზღუდვა", kind: "constraint", scope: "week", actionable: true }] }
  const weekContext: NoteContext = { ...brandContext, section: "week" }
  const revision = await submitNote(pool, "owner", { id: randomUUID(), text: weekMeaning.statements[0]!.quote, source: "text", context: weekContext }, async <T,>() => weekMeaning as T)
  assert.equal(revision.status, "applied", revision.message)
  const next = await readPlanningView(pool, "owner", brandId, currentWeek())
  assert.equal(next.run!.version, run.version + 1)
  assert.equal(next.run!.payload.priority, run.payload.priority)
  assert.ok(next.history.some(h => h.id === run.id), "prior plan remains in history")
  assert.deepEqual(await readBrandDossier(pool, "owner", brandId), before, "temporary constraints never become brand knowledge")
  assert.equal((await resolveNote(pool, "owner", revision.id, "undo")).status, "reverted")
  assert.equal((await readPlanningView(pool, "owner", brandId, currentWeek())).run!.id, run.id, "candidate-only plan revision restores prior version")

  const noChange: Interpretation = { ...weekMeaning, action: "revise_plan", statements: [{ quote: "ჩემი ტრაქტარისგაყიდვა მინდა", meaning: "მიზანია ტრაქტორის გაყიდვა", kind: "objective_reminder", scope: "week", actionable: true }] }
  const answer = await submitNote(pool, "owner", { id: randomUUID(), text: noChange.statements[0]!.quote, source: "text", context: weekContext }, async <T,>() => noChange as T)
  assert.equal(answer.status, "answered")
  assert.equal((await readPlanningView(pool, "owner", brandId, currentWeek())).run!.id, run.id)
  assert.equal((await listNotes(pool, "owner", weekContext)).length, 2)
  assert.equal((await pool.query("SELECT snapshot FROM contextual_notes WHERE id=$1", [answer.id])).rows[0].snapshot, null, "no-op note keeps no domain snapshot")

  const ruleMeaning: Interpretation = { ...interpretation, action: "set_operating_rule", instruction: "ამიერიდან ემოჯი საერთოდ არ გამოიყენოთ.", statements: [{ quote: "ამიერიდან ემოჯი საერთოდ არ გამოიყენოთ.", meaning: "მომავალ კონტენტში ემოჯის აკრძალვა", kind: "standing_rule", scope: "ongoing", actionable: true }] }
  const ruleProposal = await submitNote(pool, "owner", { id: randomUUID(), text: ruleMeaning.statements[0]!.quote, source: "text", context: weekContext }, async <T,>() => ruleMeaning as T)
  assert.equal(ruleProposal.status, "proposed")
  const activeRule = await applyNote(pool, "owner", ruleProposal.id, true)
  assert.equal((await listOperatingRules(pool, "owner", brandId)).length, 1)
  assert.equal(activeRule.canUndo, true)
  const exceptionMeaning: Interpretation = { ...ruleMeaning, instruction: "Instagram-ზე ერთი ემოჯი შეიძლება გამოვიყენოთ.", statements: [{ quote: "Instagram-ზე ერთი ემოჯი შეიძლება გამოვიყენოთ.", meaning: "Instagram-ზე ერთი ემოჯის დაშვება", kind: "standing_rule", scope: "ongoing", actionable: true }] }
  const exceptionProposal = await submitNote(pool, "owner", { id: randomUUID(), text: exceptionMeaning.statements[0]!.quote, source: "text", context: weekContext }, async <T,>() => exceptionMeaning as T)
  const exception = await applyNote(pool, "owner", exceptionProposal.id, true)
  const effective = await listOperatingRules(pool, "owner", brandId)
  assert.deepEqual(effective.filter(rule => rule.effect === "allow")[0]!.scope.channels.include, ["instagram"])
  assert.deepEqual(effective.filter(rule => rule.effect === "forbid")[0]!.scope.channels.exclude, ["instagram"], "specific exception narrows the global rule without leaving overlap")
  assert.equal((await listOperatingRules(pool, "owner", brandId, false)).length, 3, "superseded source and derived narrowed rule remain in history")
  await resolveNote(pool, "owner", exception.id, "undo")
  assert.equal((await listOperatingRules(pool, "owner", brandId))[0]!.effect, "forbid", "undo restores superseded rule")
  const advertisingMeaning: Interpretation = { ...ruleMeaning, instruction: "სარეკლამო კონტენტში ერთი ემოჯი შეიძლება გამოვიყენოთ.", statements: [{ quote: "სარეკლამო კონტენტში ერთი ემოჯი შეიძლება გამოვიყენოთ.", meaning: "სარეკლამო კონტენტში ერთი ემოჯის დაშვება", kind: "standing_rule", scope: "ongoing", actionable: true }] }
  const advertisingProposal = await submitNote(pool, "owner", { id: randomUUID(), text: advertisingMeaning.statements[0]!.quote, source: "text", context: weekContext }, async <T,>() => advertisingMeaning as T)
  const advertising = await applyNote(pool, "owner", advertisingProposal.id, true)
  const narrowed = await listOperatingRules(pool, "owner", brandId)
  assert.deepEqual(narrowed.find(rule => rule.effect === "allow")!.scope.contentTypes.include, ["advertising"])
  assert.deepEqual(narrowed.find(rule => rule.effect === "forbid")!.scope.contentTypes.exclude, ["advertising"])
  await resolveNote(pool, "owner", advertising.id, "undo")
  assert.equal((await listOperatingRules(pool, "owner", brandId))[0]!.scope.contentTypes.include, "all", "undo restores the prior broader content-type rule")
  await resolveNote(pool, "owner", activeRule.id, "undo")
  assert.equal((await listOperatingRules(pool, "owner", brandId)).length, 0)

  const channelMeaning: Interpretation = { ...interpretation, action: "set_channel_policy", instruction: "Instagram-ს აღარ ვიყენებთ.", statements: [{ quote: "Instagram-ს არ ვენდობი. მოდი ამოვიღოთ.", meaning: "Instagram ოპერაციულად გაითიშოს", kind: "channel_policy", scope: "channel", actionable: true }] }
  const channelProposal = await submitNote(pool, "owner", { id: randomUUID(), text: channelMeaning.statements[0]!.quote, source: "text", context: weekContext }, async <T,>() => channelMeaning as T)
  assert.equal(channelProposal.status, "proposed")
  const disabled = await applyNote(pool, "owner", channelProposal.id, true)
  assert.equal((await listChannelPolicies(pool, "owner", brandId)).find(policy => policy.channel === "instagram")!.active, false)
  assert.equal((await pool.query("SELECT count(*)::int n FROM social_provider_account_bindings")).rows[0].n, 2, "policy preserves both existing provider bindings")
  await resolveNote(pool, "owner", disabled.id, "undo")
  assert.equal((await listChannelPolicies(pool, "owner", brandId)).find(policy => policy.channel === "instagram")!.active, true)
  const unsafeRevision = await submitNote(pool, "owner", { id: randomUUID(), text: weekMeaning.statements[0]!.quote, source: "text", context: weekContext }, async <T,>() => weekMeaning as T)
  const unsafeResult = (await pool.query<{ result: { targetId: string } }>("SELECT result FROM contextual_notes WHERE id=$1", [unsafeRevision.id])).rows[0]!.result
  await pool.query("UPDATE weekly_planning_runs SET status='ready',step='ready' WHERE id=$1", [unsafeResult.targetId])
  await pool.query("INSERT INTO weekly_post_batches(run_id,status,step,payload) VALUES($1,'ready','ready',$2::jsonb)", [unsafeResult.targetId, JSON.stringify({ ...emptyPosts(), outline: scheduleFixture(), copies: {} })])
  await assert.rejects(() => resolveNote(pool, "owner", unsafeRevision.id, "undo"), /შეიქმნა კონტენტი/)
  const ledger = (await pool.query("SELECT confirmed_at,snapshot,result FROM contextual_notes WHERE id=$1", [draft.id])).rows[0]
  assert.ok(ledger.confirmed_at && ledger.snapshot && ledger.result)

  await t.test("Results notes never forward private owner reviews, even after the original evidence form saves", async () => {
    const week = currentWeek()
    await saveOwnerInsights(pool, "owner", brandId, {
      week, inquiries: [{ caseRef: "case-abcd1234", contactRef: "contact-cdef3456", channel: "instagram",
        product: "private-item", question: "viewing", privateSummary: "private-summary", source: "collaboration", followUp: "pending" }],
      followerLocations: [{ channel: "instagram", profileUrl: "https://www.instagram.com/privatehandle/", source: "client_screenshot",
        confirmed: true, asOf: week, unit: "count", countries: [{ name: "Georgia", value: 14 }], cities: [] }],
    })
    await saveWeekEvidence(pool, "owner", brandId, {
      week, availability: "available", reviewedAt: "", observations: [{ level: "public", observation: "review-visible", source: "studio" }],
      execution: [], unknowns: [], businessContext: "",
    })
    const privateRow = await readOwnerInsights(pool, "owner", brandId, week)
    assert.equal(privateRow?.inquiries[0]?.privateSummary, "private-summary")
    assert.equal(privateRow?.followerLocations.length, 1)
    assert.equal(await readOwnerInsights(pool, "other", brandId, week), null)
    const forbidden = /private-item|private-summary|case-abcd1234|contact-cdef3456|privatehandle/
    const results = JSON.stringify(await readWeekEvidence(pool, "owner", brandId))
    assert.match(results, /review-visible/)
    assert.doesNotMatch(results, forbidden)
    const text = "რა გვიჩვენა კვირის შედეგებმა?"
    const inputs: string[] = []
    const reply = await submitNote(pool, "owner", { id: randomUUID(), text, source: "text",
      context: { brandId, week, section: "results", postKey: null, channel: null, runId: null } },
    async <T,>(call: { input: unknown }) => {
      inputs.push(JSON.stringify(call.input))
      return { statements: [{ quote: text, meaning: text, kind: "question", scope: "screen", actionable: false }],
        response: "დაკვირვება შენახულია.", clarification: "", action: "none", instruction: "", ambiguous: false } as T
    })
    assert.equal(reply.status, "answered", reply.message)
    assert.equal(inputs.length, 1)
    assert.match(inputs[0]!, /review-visible/)
    assert.doesNotMatch(inputs[0]!, forbidden)
  })

  await t.test("only confirmed brand guidance is shared across interpretation and post correction", async t => {
    const owner = "other"
    const brandId = await strategicBrandFixture(pool, owner)
    const basis = (await readBrandDossier(pool, owner, brandId))!
    const p = basis.payload
    p.sources.push({ key: "s99", title: "private-capture", url: "https://brand.invalid/products", text: "private-body", capturedAt: basis.confirmedAt })
    p.assortment = { scope: "observed", pagesWithListings: 1, rows: [
      { name: "private-product", kind: "product", category: "Furniture", sku: "private-SKU", sources: ["https://brand.invalid/products"] },
    ] }
    p.prices = [{ id: "private-price", name: "private-product", amount: "527.38", currency: "GEL",
      kind: "listed", url: "https://brand.invalid/products", evidence: "private-excerpt", capturedAt: basis.confirmedAt }]
    p.paidResearch = { key: "private-grant", status: "ready", active: ["facebook"], reports: [
      { channel: "facebook", connected: true, summary: "private-report", evidence: "private-metrics", advice: "private-advice", unknown: "unknown" },
    ] }
    p.researchMemo = { channels: { facebook: "private-research-key" } }
    await pool.query("UPDATE brand_dossiers SET payload=$2::jsonb WHERE brand_id=$1", [brandId, JSON.stringify(p)])
    const week = currentWeek()
    const run = await beginWeeklyPlanning(pool, owner, { id: randomUUID(), brandId, week, priority: "private-week-note" })
    const claim = (await claimPlanningRun(pool, owner, run.id))!
    const ready = await completePlanningFixture(claim.run)
    await finishPlanningStep(pool, claim.run, claim.token, ready.payload, "ready")
    await pool.query("UPDATE weekly_post_batches SET status='ready',step='ready',payload=$2::jsonb WHERE run_id=$1", [run.id, JSON.stringify(payload)])
    const version = (await readPlanningView(pool, owner, brandId, week)).posts!.updatedAt
    const selection = { ...context, brandId, runId: run.id, postVersion: version, target: { ...context.target!, version } }
    const previous = { OPENAI_API_KEY: process.env.OPENAI_API_KEY, OPENAI_CONTEXTUAL_NOTES_MODEL: process.env.OPENAI_CONTEXTUAL_NOTES_MODEL,
      UNDA_TEAM_CACHE: process.env.UNDA_TEAM_CACHE }
    t.after(() => {
      for (const [k,v] of Object.entries(previous)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    })
    process.env.OPENAI_API_KEY = "offline-test"
    process.env.OPENAI_CONTEXTUAL_NOTES_MODEL = "gpt-6.3-astra"
    const requests: string[] = []
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      assert.equal(url, "https://api.openai.com/v1/responses")
      const raw = String(init.body)
      requests.push(raw)
      const body = JSON.parse(raw)
      const job = JSON.parse(typeof body.input === "string" ? body.input : body.input.at(-1).content)
      const value = job.current ? newCopy : job.message === input.text ? interpretation : {
        ...interpretation, action: "none", instruction: "",
        statements: [{ quote: job.message, meaning: job.message, kind: "question", scope: "screen", actionable: false }],
      }
      return Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(value) }] }] })
    })
    const cache = async () => (await pool.query("SELECT slot,content FROM team_context_cache WHERE owner_id=$1 AND brand_id=$2", [owner,brandId])).rows
    const submit = (text: string) => submitNote(pool, owner, { id: randomUUID(), text, source: "text", context: selection })
    process.env.UNDA_TEAM_CACHE = "off"
    assert.equal((await submit("რატომ ავირჩიეთ ეს ტექსტი?")).status, "answered")
    process.env.UNDA_TEAM_CACHE = "on"
    assert.equal((await withinFreeStudy(owner, brandId, { id: randomUUID(), token: randomUUID() }, () => submit("რა არის მიზანი?"))).status, "answered")
    assert.deepEqual(await cache(), [])
    const result = await submit(input.text)
    assert.equal(result.status, "applied", result.message)
    assert.equal(requests.length, 4)
    const [off, free, explanation, correction] = requests.map(r => JSON.parse(r))
    for (const raw of requests) {
      assert.doesNotMatch(raw, /private-|527\.38|brand\.invalid|paidResearch|researchMemo|channelStudy|channelResearch|approvedStrategy|exactExcerpt|"tools"/)
      assert.match(raw, /internal_guidance_only/)
    }
    const stored = await cache()
    assert.deepEqual(stored.map(r => r.slot), ["brand"])
    const guidance = JSON.parse(stored[0].content)
    assert.deepEqual(guidance.catalog.categories, ["Furniture"])
    for (const plain of [off, free]) {
      assert.equal(plain.prompt_cache_options, undefined)
      assert.deepEqual(JSON.parse(plain.input).brandKnowledge, guidance)
    }
    for (const shared of [explanation, correction]) {
      assert.equal(shared.prompt_cache_options.mode, "explicit")
      assert.equal(shared.prompt_cache_key, explanation.prompt_cache_key)
      assert.equal(shared.input[1].content[0].prompt_cache_breakpoint.mode, "explicit")
      assert.deepEqual(JSON.parse(shared.input[1].content[0].text), { brandKnowledge: guidance })
      assert.doesNotMatch(shared.input.at(-1).content, /brandKnowledge|internal_guidance_only/)
    }
    const job = JSON.parse(explanation.input.at(-1).content)
    assert.deepEqual(job.selectedTarget, selection.target)
    assert.deepEqual(job.selectedPost.copy, payload.copies.p1)
    assert.deepEqual(job.recentConversation.map((n: {text:string}) => n.text), ["რატომ ავირჩიეთ ეს ტექსტი?", "რა არის მიზანი?"])
    assert.equal(job.plan.objective.objective, ready.payload.plan!.objective.objective)
    assert.deepEqual(job.strategy.channels.map((c: {channel:string}) => c.channel), ["facebook"])
    assert.equal(JSON.parse(correction.input.at(-1).content).instruction, interpretation.instruction)
    assert.equal((await pool.query("SELECT 1 FROM contextual_note_model_runs WHERE note_id=$1", [result.id])).rowCount, 2)

    const empty = randomUUID()
    await pool.query("INSERT INTO brands(id,workspace_id,created_at) SELECT $1,id,now() FROM workspaces WHERE owner_user_id=$2", [empty,owner])
    const withoutDossier = await submitNote(pool, owner, { id: randomUUID(), text: "რა ვიცით?", source: "text",
      context: { ...brandContext, brandId: empty } })
    assert.equal(withoutDossier.status, "answered", withoutDossier.message)
    const plain = JSON.parse(requests.at(-1)!)
    assert.equal(plain.prompt_cache_options, undefined)
    assert.equal(JSON.parse(plain.input).brandKnowledge, null)
    assert.equal((await pool.query("SELECT 1 FROM team_context_cache WHERE brand_id=$1", [empty])).rowCount, 0)
  })
})
