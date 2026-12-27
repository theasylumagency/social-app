import {Pool} from "pg"
import {lockedVisualWallet} from "./src/infrastructure/postgres/visual-credit-store"
import {postStageModel,teamModel,creativeTeamEnabled} from "./src/infrastructure/models/runtime-policy"
import {usageCost} from "./src/application/admin-console/prices"
const mode=process.argv[2]??"i"
const owner=process.env.META_TRIAL_OWNER_ID!
const pool=new Pool({connectionString:process.env.DATABASE_URL,max:1})
const letters="აბგდევზთიკლმნოპჟრსტუფქღყშჩცძწჭხჯჰ"
const hand="abgdevzTiklmnopJrstuFqRySCcZwWxjh"
export const tr=(str:string)=>String(str).replace(/[ა-ჰ]/gu,v=>hand[letters.indexOf(v)]!).replace(/[^ -~]/g," ").replace(/ +/g," ").trim()
const db=await pool.connect()
let run
try{
 await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
 const list=(await db.query(`SELECT b.id,b.workspace_id,p.name,p.website,
 (SELECT count(*) FROM brand_dossiers d WHERE d.brand_id=b.id) AS dossiers,
 (SELECT count(*) FROM brand_discovery_sessions d WHERE d.brand_id=b.id AND d.payload?'understanding') AS studies,
 (SELECT string_agg(distinct s.status,',') FROM social_strategies s WHERE s.brand_id=b.id) AS strategy,
 (SELECT string_agg(distinct kind,',') FROM cabinet_strategy_events e WHERE e.brand_id=b.id and e.actor_id=w.owner_user_id) AS cabinet,
 (SELECT count(*) FROM weekly_planning_runs r WHERE r.brand_id=b.id) AS weeks,
 (SELECT string_agg(distinct a.channel,',') FROM social_provider_account_bindings a JOIN social_provider_profiles f USING(brand_id,provider,provider_profile_ref)
 WHERE a.brand_id=b.id AND a.provider='zernio' AND a.connection_status='connected' AND a.binding_status='active' AND f.status='active') AS channels,
 EXISTS(SELECT 1 FROM facebook_spaces a WHERE a.owner_id=w.owner_user_id AND a.brand_id=b.id AND page IS NOT NULL) AS fb,
 EXISTS(SELECT 1 FROM ig_trial_connections a WHERE a.owner_id=w.owner_user_id AND a.brand_id=b.id) AS ig,
 (SELECT count(*) FROM direct_channel_jobs a WHERE a.brand_id=b.id AND a.state='published') AS published,
 (SELECT count(*) FROM facebook_posts a JOIN facebook_spaces s USING(space) WHERE s.brand_id=b.id AND a.status='published') AS fp
 FROM workspaces w JOIN brands b ON w.id=b.workspace_id JOIN brand_profiles p ON p.brand_id=b.id
 WHERE w.owner_user_id=$1 AND NOT p.archived ORDER BY p.name`,[owner])).rows
 const wallets=new Map()
 for (const b of list) {
   if (!wallets.has(b.workspace_id)){
     const reader={query:(q:string,a:unknown[])=>{
       if (q.trimStart().startsWith("INSERT INTO visual_credit_ledger("))return Promise.resolve({rows:[],rowCount:0})
       if (!/^SELECT /i.test(q.trimStart()))throw Error("Read only")
       return db.query(q,a)
     }}
     const w=await lockedVisualWallet(reader as never,{userId:owner,workspaceId:b.workspace_id})
     wallets.set(b.workspace_id,{key:wallets.size+1,available:w.availableCredits,included:w.includedCredits,purchased:w.purchasedCredits,held:w.reservedCredits,period:w.period})
   }
   b.wallet=wallets.get(b.workspace_id)
 }
 if(mode==="i"){
 console.log("WX PREFLIGHT",list.length,creativeTeamEnabled(),process.env.OPENAI_PLANNING_MODEL||"default",postStageModel("outline"),teamModel("director").model,teamModel("explore" as never).model,teamModel("check").model)
 for(const w of wallets.values())console.log("wallet",w.key,"free",w.available,"plan",w.included,"extra",w.purchased,"held",w.held,"quota",w.period?.quota,w.period?.end.toISOString(),w.period?.continues)
 for(const b of list){
  console.log("B",tr(b.name).slice(0,32),"W"+b.wallet.key,"dossiers",b.dossiers,"studies",b.studies,"weeks",b.weeks,"strategy",b.strategy||"-","cab",b.cabinet||"-")
  console.log("   provider",b.channels||"-","FB",b.fb,"IG",b.ig,"published",b.published,b.fp)
 }
 const h=(await db.query(`SELECT step,model,count(*)::int AS n,sum(input_tokens)::int AS i,sum(cached_tokens)::int AS c,sum(cache_write_tokens)::int AS w,sum(output_tokens)::int AS o,sum(invoice_usd) AS price FROM model_usage WHERE owner_id=$1 AND metered AND outcome='ok' AND (stage='images' OR step IN ('reel_direction','reel_video','reel_review')) GROUP BY step,model`,[owner])).rows
 for(const x of h)console.log("avg",tr(x.step),tr(x.model),x.n,usageCost({model:x.model,day:"2026-12-27",long:false,input:x.i,cached:x.c,cacheWrite:x.w,output:x.o,seconds:0,invoiceUsd:x.price===null?null:Number(x.price)})!/x.n)
 }else{
  const mod=await import("./wx-run.mts")
  run=await mod.prepare(db,list,owner,mode,tr)
 }
}finally{await db.query("ROLLBACK");db.release();await pool.end()}
if(run)await run()
console.log("WX END",mode)
