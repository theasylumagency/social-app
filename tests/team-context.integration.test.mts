import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { Pool } from "pg"
import { planningDiscoveryPayload } from "../src/blueprints/social/brand-discovery/model"
import type { ChannelStudy } from "../src/blueprints/social/strategy/channel-study"
import { prepareContext, type ContextCache, type PreparedContext } from "../src/infrastructure/models/team-context"
import { contextCache, contextLoader, weeklyContext } from "../src/infrastructure/postgres/team-context-cache"
import { completePlanningFixture, planningFixture } from "./weekly-planning-fixture"

const slots = ["brand", "strategy", "facebook", "instagram"]
const rows = (context: PreparedContext) =>
  context.parts.map(({slot, fingerprint, content}) => ({slot, fingerprint, content}))

async function fixture(brandId: string) {
  const run = await planningFixture()
  run.brandId = brandId
  const strategy = run.payload.socialStrategy!
  strategy.brandId = brandId
  const channels: ChannelStudy = {
    status: "ready", key: "private-account-key", active: ["facebook", "instagram"],
    reports: (["facebook", "instagram", "linkedin"] as const).map(channel => ({
      channel, connected: channel !== "linkedin", summary: "Summary " + channel,
      evidence: "Evidence " + channel, advice: "Direction " + channel, unknown: "Unknown " + channel,
    })),
  }
  strategy.payload.channelStudy = channels
  strategy.payload.comment = "internal-owner-comment"
  const basis = run.payload.basis
  basis.payload.sources.push({ key:"s1", url:"https://brand.example/catalog", title:"Listings",
    capturedAt:basis.confirmedAt, text:"raw-website-body" })
  basis.payload.assortment = { scope:"observed", pagesWithListings:1, rows:[
    { kind:"product", name:"private-ledger-product", sources:["https://brand.example/catalog"] },
  ] }
  return {run, source:{ basis, strategy }}
}

test("PostgreSQL team context uses immutable, independently expiring entries scoped to the workspace", {
  skip: !process.env.DATABASE_URL,
}, async t => {
  const connectionString = process.env.DATABASE_URL!
  const schema = "team_context_test_" + randomUUID().replaceAll("-", "")
  assert.match(schema, /^team_context_test_[0-9a-f]{32}$/)
  const admin = new Pool({connectionString, max:1})
  const worker = () => new Pool({connectionString, max:1, options:"-c search_path=" + schema})
  const first = worker(), second = worker()
  t.after(async () => {
    await Promise.all([first.end(), second.end()])
    try { await admin.query("DROP SCHEMA IF EXISTS " + schema + " CASCADE") }
    finally { await admin.end() }
  })
  await admin.query("CREATE SCHEMA " + schema)
  const connections = await Promise.all([first, second].map(pool =>
    pool.query("SELECT current_schema() AS scope, pg_backend_pid() AS pid")))
  assert.ok(connections.every(c => c.rows[0].scope === schema))
  assert.notEqual(connections[0]!.rows[0].pid, connections[1]!.rows[0].pid)
  // Only these migrations are needed. Never install or modify any public schema objects.
  for (const migration of ["0001_brand_ingestion", "0003_auth", "0004_workspace_ownership", "0064_team_context_cache"]) {
    await first.query(await readFile(new URL("../db/migrations/" + migration + ".sql", import.meta.url), "utf8"))
  }
  await first.query(`
    CREATE TABLE social_strategies (id uuid PRIMARY KEY, brand_id text, owner_user_id text,
      status text, revision integer, payload jsonb);
    INSERT INTO auth_user(id,name,email,"emailVerified") VALUES
      ('owner','owner','owner@example.invalid',true), ('other','other','other@example.invalid',true);
    INSERT INTO workspaces(id,owner_user_id) VALUES ('w1','owner'), ('w2','other');
    INSERT INTO brands(id,workspace_id,created_at)
      SELECT id,'w1',now() FROM unnest(ARRAY['shared','edited','expiry','private','sibling','race']) AS id;
    INSERT INTO brands(id,workspace_id,created_at) VALUES ('foreign','w2',now())`)
  const entries = async (brand: string) => (await first.query(`
    SELECT slot, fingerprint, content, created_at::text AS created, expires_at::text AS expiry,
      expires_at = created_at + interval '7 days' AS full_life,
      expires_at > now() AS valid FROM team_context_cache
      WHERE brand_id=$1 ORDER BY slot, fingerprint`, [brand])).rows

  await t.test("one lease shares a single read and a second worker reuses the same four entries after a JSONB round trip", async () => {
    const {run, source} = await fixture("shared")
    source.strategy.payload.proposal!.plan.barriers.push(source.strategy.payload.comment)
    await first.query("INSERT INTO social_strategies VALUES ($1, 'shared', 'owner','approved',1,$2)",
      [source.strategy.id, source.strategy.payload])
    const load = contextLoader(first, "owner", "shared", source)
    const once = load()
    assert.strictEqual(load(), once)
    const cold = await once
    assert.deepEqual(cold.hits, [])
    assert.deepEqual(cold.parts.map(p => p.slot), slots)
    const saved = await entries("shared")
    assert.equal(saved.length, 4)
    assert.ok(saved.every(r => r.full_life && r.valid))
    assert.doesNotMatch(JSON.stringify(saved), /private-account-key|internal-owner-comment|raw-website-body|private-ledger-product|linkedin/)
    run.payload.basis = {...source.basis, payload:planningDiscoveryPayload(source.basis.payload)}
    run.payload.priority = "private-priority-for-current-week"
    run.payload.socialStrategy!.payload.comment=""
    const loaded = (await second.query("SELECT $1::jsonb AS run", [JSON.stringify(run)])).rows[0].run
    const warm = await weeklyContext(second, loaded)()
    assert.deepEqual(warm.hits, slots)
    assert.equal(warm.key, cold.key)
    assert.deepEqual(rows(warm), rows(cold))
    assert.deepEqual(await entries("shared"), saved, "hits do not renew the TTL")
    loaded.payload.socialStrategy.payload.channelStudy.active = ["facebook"]
    const disconnected = await weeklyContext(second, loaded)()
    assert.deepEqual(disconnected.parts.map(p => p.slot), ["brand", "strategy", "facebook"])
    assert.deepEqual(disconnected.hits, ["brand", "strategy", "facebook"])
    const ready=await completePlanningFixture(run)
    const planned=await weeklyContext(first,ready)()
    assert.deepEqual(planned.hits,slots)
    const week=planned.parts.find(p=>p.slot==="week")!
    assert.equal(JSON.parse(week.content).objective,ready.payload.plan!.objective.objective)
    assert.doesNotMatch(week.content,/private-priority|internal-owner-comment/)
    assert.deepEqual((await weeklyContext(second,ready)()).hits,["brand","strategy","week","facebook","instagram"])
    const next=structuredClone(ready)
    next.version++
    next.payload.plan={...next.payload.plan!,version:next.version,
      objective:{...next.payload.plan!.objective,objective:"new weekly goal"}}
    const changed=await weeklyContext(second,next)()
    assert.deepEqual(changed.hits,slots)
    assert.match(changed.parts.find(p=>p.slot==="week")!.content,/new weekly goal/)
    next.status="changesRequested"
    assert.deepEqual((await weeklyContext(first,next)()).parts.map(p=>p.slot),slots)
    await first.query("UPDATE social_strategies SET status='superseded'")
    assert.deepEqual((await weeklyContext(second, loaded)()).parts.map(p=>p.slot),["brand"])
  })

  await t.test("in-place edits invalidate only the affected part and a late worker cannot restore an older revision", async () => {
    const {source} = await fixture("edited")
    const cache = contextCache(first, "owner", "edited")
    const original = await prepareContext("owner", "edited", source, cache)
    const next = structuredClone(source)
    next.basis.payload.understanding!.positioning = "New approved positioning"
    const brand = await contextLoader(second, "owner", "edited", next)()
    assert.deepEqual(brand.hits, ["strategy", "facebook", "instagram"])
    next.strategy.payload.proposal!.objective = "New approved objective"
    const strategy = await contextLoader(second, "owner", "edited", next)()
    assert.deepEqual(strategy.hits, ["brand", "facebook", "instagram"])
    next.strategy.payload.channelStudy!.reports[1]!.summary = "New Instagram analysis"
    const channel = await contextLoader(second, "owner", "edited", next)()
    assert.deepEqual(channel.hits, ["brand", "strategy", "facebook"])
    assert.match(JSON.stringify(channel.parts), /New Instagram analysis/)
    assert.equal((await entries("edited")).length, 7)
    await cache.write(original.parts.map(p => ({...p, content:'{"late":true}'})))
    const latest = await contextLoader(first, "owner", "edited", next)()
    assert.deepEqual(latest.hits, slots)
    assert.deepEqual(rows(latest), rows(channel))
    assert.deepEqual(rows(await prepareContext("owner", "edited", source, cache)), rows(original))
  })

  await t.test("an expired entry is rebuilt from its source without touching fresh siblings", async () => {
    const {source} = await fixture("expiry")
    const cold = await contextLoader(first, "owner", "expiry", source)()
    const fresh = await entries("expiry")
    const expired = await first.query(`UPDATE team_context_cache SET created_at=now()-interval '8 days',
      expires_at=now()-interval '1 day', content='{"expired":true}'
      WHERE owner_id='owner' AND brand_id='expiry' AND slot='facebook'`)
    assert.equal(expired.rowCount,1)
    const rebuilt = await contextLoader(second,"owner","expiry",source)()
    assert.deepEqual(rebuilt.hits, ["brand","strategy","instagram"])
    assert.deepEqual(rows(rebuilt), rows(cold))
    const after = await entries("expiry")
    assert.equal(after.length,4)
    assert.ok(after.every(r=>r.full_life && r.valid))
    assert.deepEqual(after.filter(r=>r.slot!=="facebook"), fresh.filter(r=>r.slot!=="facebook"))
    assert.deepEqual((await contextLoader(first,"owner","expiry",source)()).hits,slots)
  })

  await t.test("same-content brands and owners are isolated and revoked ownership fences new reads and delayed writes", async () => {
    const {source} = await fixture("private")
    const data = {basis:source.basis}
    const a = await contextLoader(first,"owner","private",data)()
    const b = await contextLoader(second,"owner","sibling",data)()
    const c = await contextLoader(second,"other","foreign",data)()
    assert.equal(new Set([a,b,c].map(ctx=>ctx.key)).size,3)
    assert.equal(new Set([a,b,c].map(ctx=>ctx.parts[0]!.fingerprint)).size,3)
    assert.ok([a,b,c].every(ctx=>ctx.hits.length===0))
    assert.deepEqual(await contextCache(second,"owner","sibling").read(rows(a)),[])
    assert.deepEqual(await contextCache(second,"other","foreign").read(rows(a)),[])
    await assert.rejects(contextLoader(second,"other","private",data)(),/Unowned context/)
    await assert.rejects(contextLoader(second,"owner","sibling",source)(),/Context scope mismatch/)
    const previous = contextCache(first,"owner","private")
    await first.query("UPDATE brands SET workspace_id='w2' WHERE id='private'")
    await assert.rejects(previous.read(rows(a)),/Unowned context/)
    await previous.write([{...a.parts[0]!, fingerprint:"0".repeat(64), content:'{"late":true}'}])
    assert.equal((await entries("private")).length,1)
    const transferred = await contextLoader(second,"other","private",data)()
    assert.deepEqual(transferred.hits,[])
    assert.notEqual(transferred.key,a.key)
    assert.notEqual(transferred.parts[0]!.fingerprint,a.parts[0]!.fingerprint)
    await second.query("DELETE FROM brands WHERE id='private'")
    assert.deepEqual(await entries("private"),[])
  })

  await t.test("two independent cold workers race to populate the same immutable keys", async () => {
    const {source} = await fixture("race")
    // Both workers must finish the empty SELECT before either INSERT starts.
    const gate = Promise.withResolvers<void>()
    let reads = 0
    function raced(pool:Pool):ContextCache {
      const db=contextCache(pool,"owner","race")
      return {write:db.write,async read(keys) {
        const result = await db.read(keys)
        if (++reads===2) gate.resolve()
        await gate.promise
        return result
      }}
    }
    const [a,b] = await Promise.all([prepareContext("owner","race",source,raced(first)),
      prepareContext("owner","race",source,raced(second))])
    assert.deepEqual(a.hits,[])
    assert.deepEqual(b.hits,[])
    assert.deepEqual(rows(a),rows(b))
    assert.equal((await entries("race")).length,4)
    const warm=await contextLoader(first,"owner","race",source)()
    assert.deepEqual(warm.hits,slots)
    assert.deepEqual(rows(warm),rows(a))
  })
})
