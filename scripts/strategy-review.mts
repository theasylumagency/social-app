// Only run the read-only analytics and cabinet review path. No planning,
// model calls, billing, messages, or publishing. Repeated runs are idempotent.
import {Pool} from "pg"
import {lastSunday} from "../src/lib/brand/strategy"
import {shift} from "../src/application/analytics/brand-overview"
import {cabinetStrategy} from "../src/infrastructure/postgres/cabinet-strategy-store"

if(!process.env.DATABASE_URL||process.env.BILLING_MODE!=="flitt-sandbox")throw Error("Cabinet configuration missing")
const db=new Pool({connectionString:process.env.DATABASE_URL,max:4})
const now=new Date(),end=lastSunday(now)
try{
  const {rows}=await db.query<{owner:string;brand:string}>(`
    WITH approved AS (
      SELECT DISTINCT ON (brand_id) brand_id,actor_id,recorded_at
        FROM cabinet_strategy_events WHERE kind='approved' ORDER BY brand_id,id DESC
    )
    SELECT b.id AS brand,w.owner_user_id AS owner FROM approved a JOIN brands b ON b.id=a.brand_id
      JOIN workspaces w ON w.id=b.workspace_id AND w.owner_user_id=a.actor_id
      JOIN brand_profiles bp ON bp.brand_id=b.id AND NOT bp.archived
      JOIN sandbox_checkouts c ON c.workspace_id=w.id AND c.state='approved'
        AND c.demo_expired_at IS NULL AND c.demo_refund_at IS NULL AND c.cycle_end>now()
      WHERE (a.recorded_at AT TIME ZONE 'UTC')::date<$2::date
        AND EXISTS (SELECT 1 FROM social_provider_account_bindings s WHERE s.brand_id=b.id AND s.provider='zernio'
          AND s.binding_status='active' AND s.connection_status='connected' AND s.can_fetch_analytics)
        AND NOT EXISTS (SELECT 1 FROM cabinet_strategy_events e WHERE e.brand_id=b.id AND e.kind='review' AND e.period_end=$1::date)
      ORDER BY a.recorded_at`,[end,shift(end,-6)])
  let reviewed=0,failed=0
  for(const row of rows){
    try{
      const data=await cabinetStrategy(db,row.owner,row.brand,{action:"read"},undefined,now)
      if(data?.archive.some(r=>r.kind==="review"&&r.frame.weeks.at(-1)?.date===end))reviewed++
      if(data?.frame.status==="limit")break
    }catch{failed++}
  }
  console.log("UNDA_WEEKLY_REVIEW",end,{eligible:rows.length,reviewed,failed})
  if(failed)process.exitCode=1
}finally{await db.end()}
