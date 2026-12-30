import {readFile,rename,writeFile,unlink} from "node:fs/promises"
import {randomUUID} from "node:crypto"
import {Pool} from "pg"
import {modelFailure} from "../infrastructure/models/runtime-policy"
import {replayWeek,replayHtml,type ReplayState} from "./weekly-replay.mjs"
import {REPLAY_DIR} from "./replay-view"

// Dedicated service only. The command is never imported from a web route.
if(process.env.UNDA_WEEKLY_TRIAL!=="read-only" || !process.env.CREDENTIALS_DIRECTORY)throw Error("Service only")
const config=JSON.parse(await readFile(process.env.CREDENTIALS_DIRECTORY+"/trial","utf8"))
for(const [key,value] of Object.entries(config)) {
  if(typeof value==="string" && /^(?:BILLING_MODE|DATABASE_URL|OPENAI_API_KEY|OPENAI_[A-Z_]+_MODEL|SOCIAL_[A-Z_]+)$/.test(key))
    process.env[key]=value
}
if(!process.env.DATABASE_URL||!process.env.OPENAI_API_KEY)
  throw Error("Experiment environment required")
process.umask(0o077)
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:1,connectionTimeoutMillis:10000})
async function atomic(file:string,data:unknown) {
  const target=REPLAY_DIR+"/"+file+".json", tmp=target+"."+randomUUID()
  try {
    await writeFile(tmp,JSON.stringify(data),{flag:"wx",mode:0o600})
    await rename(tmp,target)
  }finally{await unlink(tmp).catch(()=>{})}
}
let last:ReplayState|undefined
async function progress(failure?:string) {
  const state=last
  const step=state?.usage.at(-1)
  await atomic("status",{
    stage:state?.stage??"sources",calls:state?.usage.length??0,step:step?.step??"none",
    accepted:step?.valid??false,notes:state?.ownerNotes??0,copies:Object.keys(state?.posts.copies??{}).length,
    posts:state?.posts.outline?.posts.length??0,failure:failure??"none",
  })
}
async function save(state:ReplayState) {
  await atomic("state",state)
  last=state
  await progress()
  const {ownerId,brandId,runId,week}=state
  await atomic("report",{ownerId,brandId,runId,week,until:Date.now()+7*86400000,html:replayHtml(state)})
}
try {
  const saved=await readFile(REPLAY_DIR+"/state.json","utf8").catch(error=>{
    if(error.code!=="ENOENT")throw error
  })
  if(saved)last=JSON.parse(saved)
  await progress()
  const client=await pool.connect()
  try {
    await client.query("SET default_transaction_read_only = on")
    await client.query("SET statement_timeout = '20s'")
    const state=await replayWeek(client,{site:"rodo.ge",week:"2026-12-28",resume:last,save})
    await save(state)
  } finally {client.release()}
} catch (err) {
  const {kind,httpStatus,networkCode}=modelFailure(err)
  const message=err instanceof Error?err.message:""
  const category=["Replay requires","Missing or changed","Replay checkpoint","Missing original","Invalid replay","ჯერ სამივე","არხები ან","No eligible"].findIndex(m=>message.startsWith(m))
  const line=err instanceof Error ? err.stack?.match(/(?:weekly-replay|run-weekly-replay)\.[mc]?ts:(\d+):/)?.[1] : undefined
  const code=(err as {code?:string})?.code
  const sqlCode=typeof code==="string"&&/^[A-Z0-9]{5}$/.test(code)?code:null
  await progress([kind,httpStatus,networkCode,sqlCode,category>=0?"scope"+category:undefined,line].filter(Boolean).join("_"))
  process.exitCode=1
} finally {await pool.end()}
