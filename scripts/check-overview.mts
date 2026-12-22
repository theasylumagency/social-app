/** Read-only preflight. Never emit account identifiers, data, provider payloads or credentials. */
import { Pool } from "pg"
import { shift,utcDate,keys } from "../src/application/analytics/brand-overview"
import { overviewAccounts,overviewActions } from "../src/infrastructure/postgres/overview-store"
import { createZernioClient, ZernioClientError } from "../src/infrastructure/zernio/client"
import { readZernioEnvironment } from "../src/infrastructure/zernio/environment"
import { readSeries } from "../src/infrastructure/zernio/brand-overview"

const pool=new Pool({connectionString:process.env.DATABASE_URL,options:"-c default_transaction_read_only=on"})
try{
  const apiKey=process.env.ZERNIO_ANALYTICS_KEY
  if(!apiKey)throw Error()
  const client=createZernioClient({...readZernioEnvironment(),apiKey},{timeoutMs:10000})
  const {rows}=await pool.query<{brand:string;owner:string}>(`SELECT w.owner_user_id AS owner,b.id AS brand
    FROM social_provider_account_bindings a JOIN brands b ON b.id=a.brand_id JOIN workspaces w ON b.workspace_id=w.id
    WHERE a.provider='zernio' AND a.connection_status='connected' AND a.binding_status='active' AND a.can_fetch_analytics
    ORDER BY a.connected_at LIMIT 1`)
  const scope=rows[0]
  if(scope){
    const last=shift(utcDate(Date.now()),-1)
    await overviewActions(pool,scope.owner,scope.brand,last)
    const accounts=await overviewAccounts(pool,scope.owner,scope.brand)
    const checked=new Set<string>()
    for(const account of accounts){
      if(!account.allowed||checked.has(account.channel))continue
      const s=await readSeries(client,account,shift(last,-59),last)
      checked.add(account.channel)
      console.log("UNDA_METRICS_OK",s.channel,"currentFollowers="+(s.currentFollowers!=null),
        ...keys.map(k=>k+"Days="+s.points.filter(p=>p[k]!==null).length))
    }
    if(!checked.size)console.log("No eligible connection")
  }else console.log("No active connection")
  console.log("UNDA_OVERVIEW_PREFLIGHT_OK")
}catch(error){
  console.error("Preflight failed",error instanceof ZernioClientError?error.status:"check SQL or metric contract")
  process.exitCode=1
}finally{await pool.end()}
