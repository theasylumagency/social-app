import test from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import type { Pool } from "pg"
import { feedTrialResponse, trialId, type TrialId } from "../src/experiments/feed-trial-report"
import { trialMeter, trialReceipt } from "../src/experiments/feed-trial-meter"

const params = (query: string) => new URLSearchParams(query)
const request = params("feedTrial=rodo")
const item = {
  site: "rodo.ge", ownerId: "owner", brandId: "brand", runId: "run", week: "2026-12-28",
  until: Date.now() + 300_000, html: "<p>private</p>",
}

async function absent(response: Response) {
  assert.equal(response.status, 404)
  assert.equal(await response.text(), "")
  assert.match(response.headers.get("cache-control")!, /private, no-store/)
}

test("cabinet passes only a verified session owner and invalid trial requests never read a report", async () => {
  const route = await readFile(new URL("../src/app/cabinet/brand/route.ts", import.meta.url), "utf8")
  assert.match(route, /if\s*\(params\.has\("feedTrial"\)\)\s*\{\s*const session\s*=\s*await currentSession\(\)\s*return feedTrialResponse\(params,\s*session\?\.user\.emailVerified\s*\?\s*session\.user\.id\s*:\s*undefined,\s*getDatabasePool\)/)
  let reads = 0, connections = 0
  const read = async () => { reads++; return JSON.stringify(item) }
  const db = () => { connections++; throw Error("unexpected database connection") }
  for (const id of ["rodo", "agro", "unda"]) assert.equal(trialId(params("feedTrial=" + id)), id)
  for (const query of ["", "feedTrial=", "feedTrial=other", "feedTrial=rodo&extra=1", "feedTrial=rodo&feedTrial=agro"]) {
    assert.equal(trialId(params(query)), undefined)
    await absent(await feedTrialResponse(params(query), item.ownerId, db, read))
  }
  await absent(await feedTrialResponse(request, undefined, db, read))
  assert.equal(reads, 0)
  await absent(await feedTrialResponse(request, "wrong-owner", db, read))
  await absent(await feedTrialResponse(params("feedTrial=agro"), item.ownerId, db, read))
  await absent(await feedTrialResponse(request, item.ownerId, db, async () => "{"))
  await absent(await feedTrialResponse(request, item.ownerId, db, async () => JSON.stringify({ ...item, until: 1 })))
  assert.equal(connections, 0)
})

test("matching site and owner still require a current studio profile and the original weekly run", async t => {
  const original = process.env.BILLING_MODE
  process.env.BILLING_MODE = "flitt-sandbox"
  t.after(() => {
    if (original === undefined) delete process.env.BILLING_MODE
    else process.env.BILLING_MODE = original
  })
  const reads: TrialId[] = []
  const read = async (id: TrialId) => { reads.push(id); return JSON.stringify(item) }
  let profile = false, run = false
  const db = () => ({ query: async (sql: string, args: string[]) => {
    assert.match(sql, /^SELECT /)
    if (sql.includes("weekly_planning_runs")) {
      assert.deepEqual(args, [item.ownerId, item.brandId, item.runId, item.week])
      return { rowCount: run ? 1 : 0 }
    }
    assert.deepEqual(args, [item.ownerId, item.brandId])
    return { rows: profile ? [{}] : [] }
  } }) as unknown as Pool
  await absent(await feedTrialResponse(request, item.ownerId, db, read))
  profile = true
  await absent(await feedTrialResponse(request, item.ownerId, db, read))
  run = true
  const result = await feedTrialResponse(request, item.ownerId, db, read)
  assert.deepEqual(reads, ["rodo", "rodo", "rodo"])
  assert.equal(result.status, 200)
  assert.equal(await result.text(), item.html)
  assert.match(result.headers.get("content-security-policy")!, /default-src 'none'.*sandbox/)
  assert.match(result.headers.get("cache-control")!, /private, no-store/)
})

const attempt = {
  id: "call", step: "feed_instagram_open_page", promptVersion: "trial", inputHash: "hash",
  model: "gpt-6.3-astra", durationMs: 1250, validationErrors: [],
  usage: { input_tokens: 100_000, output_tokens: 1_000, input_tokens_details: {
    cached_tokens: 40_000, cache_write_tokens: 20_000, cache_write_tokens_details: { ttl_12h_tokens: 5_000 },
  } },
}
const day = "2026-12-28"

test("receipt uses observed cache reads, both write rates and long context charges, including rejected attempts", () => {
  const first = trialReceipt(attempt, day)
  // 40k ordinary, 40k cached, 15k standard writes, 5k extended writes and 1k output.
  assert.ok(Math.abs(first.costUsd! - (0.32 + 0.016 + 0.15 + 0.10 + 0.04)) < 1e-10)
  const retry = trialReceipt({ ...attempt, validationErrors: ["invalid response"],
    usage: { input_tokens: 300_000, output_tokens: 1_000 } }, day)
  assert.equal(retry.valid, false)
  assert.ok(Math.abs(retry.costUsd! - (4.80 + 0.06)) < 1e-10)
  const total = trialMeter([first, retry])
  assert.deepEqual(total.models, [attempt.model])
  assert.equal(total.calls, 2)
  assert.ok(Math.abs(total.costUsd! - 5.486) < 1e-10)
})

test("a missing, invalid or unpriced receipt makes the total unknown without discarding calls", () => {
  const known = trialReceipt(attempt, day)
  assert.equal(trialMeter([]).costUsd, null)
  for (const run of [
    { ...attempt, usage: null },
    { ...attempt, usage: { input_tokens: 100 } },
    { ...attempt, usage: { ...attempt.usage, input_tokens: 50_000 } },
    { ...attempt, model: "unpriced" },
  ]) {
    const partial = trialReceipt(run, day)
    assert.equal(partial.costUsd, null)
    const total = trialMeter([known, partial])
    assert.equal(total.costUsd, null)
    assert.equal(total.calls, 2)
  }
})

test("report without planning history is pinned to the owner's current confirmed dossier and site",async t=>{
  const original=process.env.BILLING_MODE
  process.env.BILLING_MODE="flitt-sandbox"
  t.after(()=>{if(original===undefined)delete process.env.BILLING_MODE
    else process.env.BILLING_MODE=original})
  const report={...item,site:"unda.pro",week:"",runId:"",dossier:{sessionId:"confirmed",revision:2}}
  let website="https://www.unda.pro/", current=true
  const db=()=>({query:async(sql:string,args:unknown[])=>{
    if(sql.includes("billing_access"))return {rows:[{website}]}
    assert.match(sql,/x.status='confirmed'.*x.revision=d.revision/)
    assert.match(sql,/d.id=\(SELECT max/)
    assert.deepEqual(args,[item.ownerId,item.brandId,["unda.pro"],"confirmed",2])
    return {rowCount:current?1:0}
  }}) as unknown as Pool
  const view=(r:unknown=report)=>feedTrialResponse(params("feedTrial=unda"),item.ownerId,db,async()=>JSON.stringify(r))
  assert.equal(await (await view()).text(),item.html)
  await absent(await view({...report,dossier:undefined}))
  await absent(await view({...report,runId:"other-run"}))
  current=false
  await absent(await view())
  current=true
  website="https://other.unda.pro/"
  await absent(await view())
})
