/**
 * node --import tsx scripts/agro-cache-pilot.mts --offline-fixture
 * node --import tsx scripts/agro-cache-pilot.mts --captured pages.json [--analysis v9.json]
 * node --import tsx scripts/agro-cache-pilot.mts --captured pages.json --analysis v9.json [--strategy choice.json] --local-pg
 * node --import tsx scripts/agro-cache-pilot.mts --live
 *
 * Standalone and unapproved. No production DB, team writes, tools or publication.
 * --local-pg uses a throwaway schema on the disposable test instance only.
 * Only --live contacts the website and provider. One v9 request and two internal
 * readings, no retries. Other modes stop at the provider transport boundary.
 * With --strategy, also replay an independent answer through the actual
 * brand strategist contract. No director decision or approval is simulated.
 */
import { randomUUID } from "node:crypto"
import { readFile, stat } from "node:fs/promises"
import { resolve } from "node:path"
import { Pool } from "pg"
import { cacheEconomics, LONG_CONTEXT_TOKENS, usageCost } from "../src/application/admin-console/prices"
import { lookupCatalog } from "../src/application/team/shared-assistant"
import { contextCache } from "../src/infrastructure/postgres/team-context-cache"
import { advanceDiscovery } from "../src/application/brand-discovery/advance"
import { sensitive } from "../src/application/weekly-planning/source-refresh"
import { brandStrategistCall } from "../src/blueprints/social/strategy/council"
import type { BrandMemory } from "../src/blueprints/social/strategy/model"
import { compileBrandKnowledge, strategyBrand } from "../src/blueprints/social/brand-discovery/knowledge"
import { emptyDiscovery, type BrandUnderstanding, type DiscoverySession } from "../src/blueprints/social/brand-discovery/model"
import { createBrandReasoner, type BrandModelRun } from "../src/infrastructure/models/brand-reasoning"
import { DEFAULT_ROLE_MODEL } from "../src/infrastructure/models/runtime-policy"
import { prepareContext, type CachedPart, type ContextCache } from "../src/infrastructure/models/team-context"
import type { WebsiteCorpusPage } from "../src/infrastructure/web/brand-model-extraction"
import { captureBrandWebsite } from "../src/infrastructure/web/website-discovery"

const site = "https://agro-trade.ge/"
const args = process.argv.slice(2)
const postgres=args.at(-1)==="--local-pg"
if (postgres) args.pop()
const owner="isolated-pilot", brand="agro-pilot"
const live = args[0] === "--live"
const fixture = args[0] === "--offline-fixture"
const replay = args[0] === "--captured"
const strategyFile = replay && args.length === 6 && args[2] === "--analysis" && args[4] === "--strategy" ? args[5] : undefined
if (strategyFile) args.splice(4)
const model = live ? process.env.OPENAI_BRAND_MODEL?.trim() || DEFAULT_ROLE_MODEL : DEFAULT_ROLE_MODEL
const began = Date.now()
const records: {step:string; cacheEconomics:ReturnType<typeof cacheEconomics>; estimatedUsd:number|null;
  model:string|undefined; durationMs:number; valid:boolean; input:number|null; output:number|null; cached:number|null;
  cacheWrite:number|null; cacheWrite12h:number|null}[] = []
const jobs: unknown[][] = []
const preview = new Error("Offline transport boundary")
let paidRequests = 0
let phase = "arguments"

function canonical(raw: string) {
  const url = new URL(raw)
  if (url.origin + "/" !== site || url.username || url.password || url.hash || sensitive.test(decodeURIComponent(url.pathname)))
    throw Error("Invalid site")
  return url
}

async function json(path: string) {
  const info = await stat(path)
  if (!info.isFile() || info.size > 1_000_000) throw Error("Invalid pilot input")
  return JSON.parse(await readFile(path, "utf8")) as unknown
}

const example = "ბაღის ტექნიკის შესარჩევად შეადარეთ მოდელის კოდი და დანიშნულება."
const draft: BrandUnderstanding = {
  name: "აგრო თრეიდი · საცდელი მაგალითი", summary: "მყიდველი ბაღის სამუშაოსთვის მოდელს არჩევს.",
  businessModel: "საცდელ გვერდზე ნაჩვენებია ბაღის ტექნიკის კატალოგი.",
  positioning: "მოდელის არჩევა სამუშაოს მიხედვით.", valueProposition: "მოდელების შედარება დანიშნულებით.",
  offers: [{ name: "ბაღის ტექნიკა", description: "ბაღის სამუშაოსთვის საჭირო მოდელები.", sourceKey: "s1", exactExcerpt: example }],
  catalogOperations: [{ statement: "მოდელის კოდი შეადარეთ დანიშნულებას.", sourceKey: "s1", exactExcerpt: example }],
  distinctiveSignals: [], audienceSignals: [], constraints: [], openQuestions: [],
  decisionGuides: [], experience: [], proposedVoice: null,
  voice: { traits: [], principles: [], examples: [], behaviors: [] },
}

async function pages(): Promise<readonly WebsiteCorpusPage[]> {
  if (replay) {
    const input = await json(args[1]!)
    if (!Array.isArray(input) || !input.length || input.length > 40) throw Error("Invalid capture")
    for (const page of input) {
      canonical(page.url)
      if (typeof page.text !== "string" || page.text.length > 30_000) throw Error("Invalid page")
    }
    return input
  }
  let remaining = 24
  const deadline = AbortSignal.timeout(45_000)
  return captureBrandWebsite(site, {
    ...(fixture ? { resolveAddresses: async () => ["93.184.216.34"] } : {}),
    fetchPage: async (input, init) => {
      const url = canonical(input instanceof Request ? input.url : String(input))
      if (--remaining < 0 || init?.method !== "GET" || init.redirect !== "manual") throw Error("Out of scope")
      if (fixture) return new Response(`<html lang="ka"><title>სატესტო კატალოგი</title><main><p>${example}</p></main></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } })
      return fetch(url, { ...init, credentials: "omit", signal: init.signal ? AbortSignal.any([init.signal, deadline]) : deadline })
    },
  })
}

function clean(value: string) {
  const line = value.replace(/\s+/gu, " ").trim()
  return line.length <= 360 && !sensitive.test(line) && !/\bsk-[\w-]{10,}/iu.test(line) ? line : undefined
}

const number = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null
async function meter(run: BrandModelRun) {
  if (!live) return
  const usage = (run.usage ?? {}) as { input_tokens?: number; output_tokens?: number
    input_tokens_details?: {cached_tokens?:number; cache_write_tokens?:number
      cache_write_tokens_details?: {ttl_30m_tokens?:number; ttl_12h_tokens?:number}} }
  const details=usage.input_tokens_details
  const input=number(usage.input_tokens), output=number(usage.output_tokens), cached=number(details?.cached_tokens)
  const cacheWrite=number(details?.cache_write_tokens), ttl=details?.cache_write_tokens_details
  const short=number(ttl?.ttl_30m_tokens), extended=number(ttl?.ttl_12h_tokens)
  // Match the ledger's legacy standard-write rule. An incomplete or conflicting
  // TTL breakdown cannot support a cost comparison.
  const cacheWrite12h=ttl===undefined && cacheWrite!==null ? 0 :
    short!==null && extended!==null && short+extended===cacheWrite ? extended : null
  const counts=input!==null && output!==null && cached!==null && cacheWrite!==null && cacheWrite12h!==null
    ? {model:run.model,day:new Date().toISOString().slice(0,10),long:input>LONG_CONTEXT_TOKENS,
      input,output,cached,cacheWrite,cacheWrite12h,seconds:0} : null
  const charges=counts && cacheEconomics(counts)
  records.push({step:run.step,model:clean(run.model),durationMs:run.durationMs,valid:!run.validationErrors.length,
    input,output,cached,cacheWrite,cacheWrite12h,cacheEconomics:charges,estimatedUsd:charges && counts ? usageCost(counts) : null})
}

function measured() {
  const complete=live && records.length>0 && records.length===paidRequests && records.every(r=>r.cacheEconomics)
  return {paidRequests,usage:live ? records : null,cacheEconomics:complete ? {
    baselineInputUsd:records.reduce((total,r)=>total+r.cacheEconomics!.baselineUsd,0),
    inputUsd:records.reduce((total,r)=>total+r.cacheEconomics!.inputUsd,0),
    netUsd:records.reduce((total,r)=>total+r.cacheEconomics!.netUsd,0),
    estimatedTotalUsd:records.reduce((total,r)=>total+r.estimatedUsd!,0),
  } : null}
}

const schema = {
  type:"object", additionalProperties:false, required:["sourceOrdinal","reading","verify"],
  properties: { sourceOrdinal:{type:"integer"}, reading:{type:"string",maxLength:300}, verify:{type:"string",maxLength:250} },
}
const tasks = [
  ["brand_strategist", "What choice does this buyer face? Explain one grounded implication, separate from a claim of superiority."],
  ["weekly_editor_brief", "Which precise claim needs a current catalog or delivery check? Give a useful alternative while verification is pending."],
] as const

async function pilot(database?: ContextCache) {
  if (!((live || fixture) && args.length === 1 || replay && (args.length === 2 || args.length === 4 && args[2] === "--analysis")))
    throw Error("Expected --offline-fixture, --captured pages.json [--analysis v9.json], or --live")
  if (live && !process.env.OPENAI_API_KEY?.trim()) throw Error("OPENAI_API_KEY missing")
  const now = new Date().toISOString()
  const session: DiscoverySession = { id:randomUUID(), ownerId:owner, brandId:brand, revision:1, status:"running",
    step:"sources", payload:emptyDiscovery({website:site,language:"ka",notes:""}), updatedAt:now, error:null, leaseUntil:null }
  phase = "sources"
  const capture = await pages()
  // Model-based decoding of an optional price toggle is outside the pilot.
  const sourced = await advanceDiscovery(session, {
    now:()=>now, capture:async()=>capture, reason:async()=>{throw Error("No model during capture")},
  })
  const {sources,assortment,prices} = sourced.payload
  if (!sources.length || sources.some(s=>!s.url || !canonical(s.url))) throw Error("Invalid capture")
  const summary = {pages:sources.length, listings:assortment?.rows.length ?? 0, priceObservations:prices?.length ?? 0,
    sourceMs:Date.now()-began, partial:sourced.payload.partialCatalog===true}
  if (replay && !args[3]) return {...summary,stage:"sources_only"}
  phase = "understanding"
  const raw = replay ? await json(args[3]!) : draft
  // Migrate only the two complete legacy shapes. Do not invent missing
  // research or accept incompletely filled current outputs.
  const legacy = replay && !!raw && typeof raw === "object" && !("decisionGuides" in raw)
  const analysis = legacy ? { ...raw, decisionGuides: [],
    ...(!("experience" in raw) && !("proposedVoice" in raw) ? {experience:[],proposedVoice:null} : {}) } : raw
  const transport: typeof fetch = async (url, init) => {
    if (String(url)!=="https://api.openai.com/v1/responses" || typeof init?.body!=="string" ||
        Buffer.byteLength(init.body)>600_000) throw Error("Request outside pilot")
    const request = JSON.parse(init.body)
    if (request.store!==false || request.tools?.length) throw Error("Unexpected tools or persistence")
    if (phase!=="understanding") {
      // No paid fallback without the new cache. The experiment would no
      // longer measure the same feature and might repeat a charge.
      if (!Array.isArray(request.input) || request.prompt_cache_options?.mode!=="explicit")
        throw Error("Model does not support the pilot")
      jobs.push(request.input)
    }
    if (live) {
      if (paidRequests>=3) throw Error("Model budget exhausted")
      paidRequests++
      return fetch(url,{...init,redirect:"error"})
    }
    if (phase==="strategy_replay" && strategyFile)
      return Response.json({status:"completed",output:[{type:"message",content:[{type:"output_text",text:JSON.stringify(await json(strategyFile))}]}]})
    if (phase!=="understanding") throw preview
    // The supplied draft still goes through the production v9 schema and
    // exact citation validators. Never present it as a model-generated answer.
    return Response.json({status:"completed",output:[{type:"message",content:[{type:"output_text",text:JSON.stringify(analysis)}]}]})
  }
  const options = {apiKey:live ? process.env.OPENAI_API_KEY! : "offline", fetch:transport, model, singleAttempt:true,
    reasoningEffort:"low" as const, requestTimeoutMs:120_000}
  const {payload} = await advanceDiscovery({...session,...sourced}, {
    now:()=>now, capture:async()=>{throw Error("Unexpected recrawl")}, reason:createBrandReasoner(meter,{...options,maxOutputTokens:5000}),
  })
  const brandKnowledge = compileBrandKnowledge(payload)
  if (!brandKnowledge?.observations.length) throw Error("Missing grounded observation")
  // The in-memory timestamp identifies the frozen input only. No confirmation,
  // strategy, social connection, or new brand record is created.
  const basis = {sessionId:session.id,revision:1,confirmedAt:now,payload}
  // Independent preparation by each role against the same isolated store.
  const local = new Map<string,CachedPart>()
  const cache: ContextCache = database ?? {
    async read(keys) { return keys.flatMap(k=>local.get(k.fingerprint) ?? []) },
    async write(entries) { for(const entry of entries) local.set(entry.fingerprint,entry) },
  }
  const results = []
  for (const [step,task] of tasks) {
    phase=step
    const start=performance.now()
    const teamContext=await prepareContext(owner,brand,{basis},cache)
    const preparationMs=Number((performance.now()-start).toFixed(3))
    const localBrandHit=teamContext.hits.includes("brand")
    if (localBrandHit!==(results.length>0)) throw Error("Incorrect local cache behavior")
    const reason=createBrandReasoner(meter,{...options,teamContext,maxOutputTokens:600})
    try {
      const result=await reason<{sourceOrdinal:number;reading:string;verify:string}>({
        step,version:"agro-cache-pilot-v1",schema,
        prompt:"Internal test with a provisional draft. Nothing is approved or publishable. Use one website observation, its sourceOrdinal and a separate verification need. " + task,
        input:{brandKnowledge,task,provisional:true},
        validate:value=>brandKnowledge.observations.some(o=>o.sourceOrdinal===(value as {sourceOrdinal:number}).sourceOrdinal)
          ? [] : ["Unsupported source ordinal"],
      })
      results.push({step,localBrandHit,preparationMs,sourceOrdinal:result.sourceOrdinal,reading:clean(result.reading),verify:clean(result.verify)})
    } catch(error) {
      if (live || error!==preview) throw error
      results.push({step,localBrandHit,preparationMs,preparedOnly:true})
    }
  }
  const [first,second]=jobs
  if (!first?.length || !second?.length) throw Error("Missing shared input")
  let n=0
  while (n<first.length && n<second.length && JSON.stringify(first[n])===JSON.stringify(second[n])) n++
  const boundary=first.slice(0,n).findLastIndex(m=>JSON.stringify(m).includes("prompt_cache_breakpoint"))
  const shared=JSON.stringify(first.slice(0,boundary+1))
  if (!shared.includes("internal_guidance_only") || n===first.length || n===second.length) throw Error("No common brand prefix or identical jobs")
  const codes=assortment?.rows.flatMap(row=>row.sku && clean(row.sku)?[row.sku]:[]).slice(0,2) ?? []
  const lookups=codes.length ? await lookupCatalog(payload,codes.join(","),true) : undefined
  const catalogCheck=lookups?.items.map(item=>({sku:item.sku, matches:item.sameNameVariants, ambiguous:item.ambiguous,
    declaredProperties:assortment?.rows.find(row=>row.sku && row.sku===item.sku)?.declarations?.map(d=>d.property) ?? [],
    prices:item.prices.map(p=>({amount:p.amount,currency:p.currency})),conflict:item.conflictingPrices}))
  if(codes.some(code=>code.length>=5 && shared.includes(code)))throw Error("Catalog code in shared context")
  const doc=JSON.parse((first[1] as {content:{text:string}[]}).content[0]!.text).brandKnowledge
  if(jobs.some(job=>JSON.parse((job.at(-1) as {content:string}).content).brandKnowledge))throw Error("Repeated brand")
  if (shared.includes('"proposedVoice"') || shared.includes('"brandMemory"')) throw Error("Unapproved proposal in shared context")
  let strategyReplay
  if (strategyFile) {
    phase="strategy_replay"
    const teamContext=await prepareContext(owner,brand,{basis},cache)
    const call=brandStrategistCall({brand:strategyBrand(payload),brandKnowledge})
    const choice=await createBrandReasoner(meter,{...options,teamContext,maxOutputTokens:5000})<{brandMemory:BrandMemory|null}>(call)
    if (!teamContext.hits.includes("brand") || !first.slice(0,boundary+1).every(
      (item,i)=>JSON.stringify(jobs[2]?.[i])===JSON.stringify(item))) throw Error("Strategist did not reuse the shared reference")
    strategyReplay={version:call.version,validated:true,localBrandHit:true,choice:choice.brandMemory?"proposed":"deferred"}
  }
  return {...summary,legacy,strategyReplay,decisionGuides:doc.decisionGuides?.length ?? 0,experienceHypotheses:doc.experience?.length ?? 0,cacheBackend:database ? "disposable_postgres" : "memory",stage:live?"live":"prepared_only",sharedPrefixBytes:Buffer.byteLength(shared),
    catalogCheck,sharedConstraints:doc.constraints?.length,sharedCatalogOperations:doc.catalog?.operations?.length,
    evidence:(doc.observations as typeof brandKnowledge.observations).map(({kind,statement,sourceOrdinal})=>
      ({kind,statement:clean(statement),sourceOrdinal})),results}
}

// Only an explicitly identified disposable PostgreSQL cluster on loopback
// is eligible. An ambient DATABASE_URL is never used. A private search path also
// prevents a lost connection from redirecting a query to public tables.
async function localPilot() {
  const {NODE_ENV,PGHOST,PGPORT,PGDATABASE,PGUSER,PGDATA}=process.env
  if (!(fixture && args.length===1 || replay && args.length===4 && args[2]==="--analysis") ||
      NODE_ENV!=="test" || PGHOST!=="127.0.0.1" || !PGPORT || !/^\d{1,5}$/.test(PGPORT) ||
      !PGDATABASE?.endsWith("_test") || !PGUSER || !PGDATA?.startsWith("/"))
    throw Error("--local-pg requires a fixture or captured analysis and the disposable test database")
  phase="disposable_database"
  const schema="agro_cache_"+randomUUID().replaceAll("-","")
  const db=new Pool({host:PGHOST,port:Number(PGPORT),user:PGUSER,database:PGDATABASE,max:1,connectionTimeoutMillis:3000,
    options:"-c search_path="+schema})
  try {
    const {rows:[row]}=await db.query(`SELECT current_database()=$1 AND current_user=$2
       AND inet_server_addr()='127.0.0.1' AND inet_client_addr()='127.0.0.1' AND inet_server_port()=$3
       AS local_test, current_setting('data_directory') AS directory`,[PGDATABASE,PGUSER,Number(PGPORT)])
    if (!row.local_test || resolve(row.directory)!==resolve(PGDATA))
      throw Error("Unexpected database")
    await db.query("BEGIN")
    try {
      await db.query(`CREATE SCHEMA "${schema}";
        CREATE TABLE auth_user(id text PRIMARY KEY);
        CREATE TABLE workspaces(id text PRIMARY KEY,owner_user_id text NOT NULL REFERENCES auth_user(id));
        CREATE TABLE brands(id text PRIMARY KEY,workspace_id text NOT NULL REFERENCES workspaces(id))`)
      await db.query("INSERT INTO auth_user VALUES ($1)",[owner])
      await db.query("INSERT INTO workspaces VALUES ('pilot',$1)",[owner])
      await db.query("INSERT INTO brands VALUES ($1,'pilot')",[brand])
      await db.query(await readFile(new URL("../db/migrations/0064_team_context_cache.sql",import.meta.url),"utf8"))
      const report=await pilot(contextCache(db,owner,brand))
      const result=await db.query("SELECT slot,octet_length(content) AS bytes FROM team_context_cache")
      if (result.rowCount!==1 || result.rows[0]?.slot!=="brand") throw Error("Unexpected cache rows")
      return {...report,storedBrandBytes:result.rows[0].bytes}
    } finally { await db.query("ROLLBACK") }
  } finally { await db.end() }
}

try {
  const report=postgres ? await localPilot() : await pilot()
  console.log(JSON.stringify({mode:args[0],provisional:true,...report,...measured(),totalMs:Date.now()-began},null,2))
} catch(error) {
  console.error(JSON.stringify({phase,...measured(),totalMs:Date.now()-began,
    error:phase==="arguments" && error instanceof Error ? error.message : "Pilot did not complete. No approval or publication."}))
  process.exitCode=1
}
