import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import type { PoolClient } from "pg"
import { emptyDiscovery } from "../src/blueprints/social/brand-discovery/model"
import { loadTrialSource } from "../src/experiments/feed-trial-source"
import { channelKey } from "../src/infrastructure/postgres/channel-study"
import { understanding } from "./brand-discovery-fixture"

const ownerId = "private-owner", brandId = "brand:a901fc5e-dcf8-4f32-9ad4-ac6945d0b6ab", runId = "private-run"
const website = "https://www.rodo.ge/", sourceWeek = "2026-12-28"
function fixture(t: TestContext) {
  const old = process.env.BILLING_MODE
  t.after(() => { if (old === undefined) delete process.env.BILLING_MODE; else process.env.BILLING_MODE = old })
  process.env.BILLING_MODE = "flitt-sandbox"
  const payload = emptyDiscovery({website,notes:"private-founder",language:"ka"})
  const capturedAt = "2026-12-01T10:00:00.000Z"
  const offer = {...understanding.offers[0]!,sourceKey:"site",name:"Public craft"}
  payload.sources = [{key:"site",url:website,title:"private-title",text:"",capturedAt}]
  payload.evidence = [{...offer,id:"private-evidence",key:"e1",statement:offer.name}]
  payload.understanding = {...understanding,offers:[offer],summary:"Public summary",positioning:"Public positioning",
    voice:{...understanding.voice,traits:["Quiet","private-founder","150 GEL","secret=hidden"]}}
  const basis = {payload,sessionId:"private-session",revision:1,confirmedAt:capturedAt}
  const accounts = [
    {channel:"facebook",id:"private-binding",provider:"zernio",account:"private-account",allowed:true},
    {channel:"facebook",id:"page",provider:"meta-direct",account:"private-page",allowed:true},
    {channel:"instagram",id:"private-ig",provider:"meta-direct",account:"private-account",allowed:false},
  ]
  const study = {status:"ready",active:["facebook","instagram"],key:channelKey(basis,accounts),reports:[
    {channel:"facebook",connected:true,summary:"Public study",evidence:"private-founder",unknown:"Unknown reach",advice:"private-advice"},
    {channel:"instagram",connected:true,summary:"Instagram study",evidence:"private-profile"},
    {channel:"linkedin",connected:false,summary:"private-disconnected"},
  ]}
  const record = {runId,sourceWeek,basis,study,videoPaused:true,answer:"private-answer"}
  const rows = {
    anchors:[{ownerId,brandId}],targets:[{brandId}],profiles:[{website,name:"Workshop",notes:"private-profile"}],
    accounts,records:[record],past:[
      {week:"2026-12-21",channel:"facebook",title:"Past plan",format:"image",answer:"private-answer"},
      {week:sourceWeek,channel:"facebook",title:"private-current",format:"text"},
      {week:"2026-12-21",channel:"linkedin",title:"private-disconnected",format:"text"},
    ],
  }
  const calls: {sql:string; params?:unknown[] | undefined}[] = []
  const client = {async query(text:string,params?:unknown[]) {
    const sql = text.trim()
    calls.push({sql,params})
    if (sql.includes("b.id=$1 AND")) return {rows:rows.anchors}
    if (sql.includes("billing_access")) return {rows:rows.profiles}
    if (sql.includes("brand_profiles")) return {rows:rows.targets}
    if (sql.startsWith("WITH owned")) return {rows:rows.accounts}
    if (sql.startsWith("WITH earlier")) return {rows:rows.past}
    if (sql.includes("JOIN social_strategies")) return {rows:rows.records}
    if (sql.startsWith("WITH latest")) return {rows:[{at:new Date(capturedAt),metrics:{
      likes:0,views:34,clicks:-1,shares:0.5,comments:null,raw:"private-token",hidden:999,
    }}]}
    return {rows:[]}
  }} as unknown as PoolClient
  return {client,calls,rows,record}
}

test("only exact private trial sites may start a transaction", async () => {
  for (const site of ["RODO.GE","rodo.ge ","www.rodo.ge","https://unda.pro","agro-trade.ge.invalid","other.ge"]) {
    await assert.rejects(loadTrialSource({} as PoolClient,site),/^Error: TRIAL_INVALID_SITE$/)
  }
})

test("read-only owner, brand, dossier, grant and network boundaries", async t => {
  const {client,calls,record} = fixture(t)
  const source = await loadTrialSource(client,"rodo.ge")
  assert.match(calls[0]!.sql,/REPEATABLE READ READ ONLY/)
  assert.equal(calls.at(-1)!.sql,"COMMIT")
  for (const {sql} of calls) {
    assert.match(sql,/^(BEGIN |SELECT |WITH |COMMIT)/)
    assert.doesNotMatch(sql,/\b(INSERT|UPDATE|DELETE|access_token|raw_metrics|goals|prices|ideaBank|copies|previousProposal)\b/i)
  }
  assert.match(calls[1]!.sql,/NOT p.archived[\s\S]*b.id=\$1[\s\S]*='rodo.ge' LIMIT 2/)
  assert.deepEqual(calls[1]!.params,[brandId])
  assert.deepEqual(calls[2]!.params,[ownerId,"rodo.ge"])
  assert.deepEqual(calls[3]!.params,[ownerId,brandId])
  assert.deepEqual(calls[4]!.params,[ownerId,brandId])
  assert.deepEqual(calls[5]!.params,[ownerId,brandId,"rodo.ge"])
  assert.match(calls[5]!.sql,/s.brand_id=r.brand_id AND s.owner_user_id=r.owner_user_id AND s.status='approved'/)
  assert.match(calls[5]!.sql,/d.confirmed_by=r.owner_user_id/)
  assert.match(calls[5]!.sql,/ORDER BY r.week_start DESC,r.version DESC LIMIT 1/)
  assert.deepEqual(calls[6]!.params,[ownerId,brandId,runId])
  assert.match(calls[6]!.sql,/r.week_start<cur.week_start/)
  assert.deepEqual(calls[7]!.params,[ownerId,brandId,"facebook",["private-page"],["private-binding"]])
  assert.equal(calls.length,9)
  assert.deepEqual(source.channels,["facebook","instagram"])
  assert.equal(source.videoPaused,true)
  assert.equal(source.context.linkedin,undefined)
  const fb = JSON.stringify(source.context.facebook)
  assert.match(fb,/Public study/)
  assert.match(fb,/Past plan/)
  assert.match(fb,/"counts":\{"likes":0,"views":34\}/)
  assert.doesNotMatch(fb,/Instagram study/)
  assert.doesNotMatch(JSON.stringify(source.context.instagram),/Past plan|Public study|"views"/)
  const input = JSON.stringify([source.research,source.context])
  for (const field of ["Public craft","Public summary","Public positioning","Quiet"]) assert.ok(input.includes(field))
  assert.doesNotMatch(input,/private-|150 GEL|secret=|hidden|exactExcerpt|https:|საკონტაქტო/)
  record.study.key = "retired-grant"
  assert.doesNotMatch(JSON.stringify((await loadTrialSource(client,"rodo.ge")).context),/Public study|Instagram study/)
})

test("ambiguity, inactive access, missing research and no live accounts fail closed", async t => {
  const {client,calls,rows,record} = fixture(t)
  async function rejects(code:string) {
    await assert.rejects(loadTrialSource(client,"rodo.ge"),{message:"TRIAL_"+code})
    assert.equal(calls.at(-1)!.sql,"ROLLBACK")
  }
  rows.anchors.push({ownerId:"other",brandId:"other"})
  await rejects("OWNER")
  rows.anchors.pop()
  rows.targets.push({brandId:"other"})
  await rejects("PROFILE")
  rows.targets.pop()
  rows.records.length = 0
  await rejects("MISSING_STUDY")
  rows.records.push(record)
  record.basis.payload.sources[0]!.url = "https://other.ge/"
  await rejects("MISSING_RESEARCH")
  rows.accounts.length = 0
  await rejects("NO_CHANNELS")
  rows.profiles.length = 0
  await rejects("ACCESS")
})

test("only SQLSTATE and query stage survive an unexpected database error", async t => {
  const {client,calls,rows} = fixture(t)
  Object.defineProperty(rows,"past",{get(){throw Object.assign(new Error("private detail"),{code:"42883"})}})
  await assert.rejects(loadTrialSource(client,"rodo.ge"),{message:"TRIAL_HISTORY_42883"})
  assert.equal(calls.at(-1)!.sql,"ROLLBACK")
})
