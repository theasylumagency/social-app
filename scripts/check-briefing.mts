/** Staging smoke check. No provider calls, writes, identifiers or rendered content in logs. */
import { randomUUID } from "node:crypto"
import { Pool } from "pg"
import { createElement as h,type ReactElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { PaidBriefing,StudyBriefing } from "../src/app/cabinet/briefing"
import { currentWeek } from "../src/application/dashboard/model"
import { readBriefing } from "../src/infrastructure/postgres/cabinet-briefing-store"
import { overviewActions } from "../src/infrastructure/postgres/overview-store"
import { initialStudy } from "../src/lib/brand/initial-study"
import { getFreeStudy,type FreeStudy } from "../src/lib/brand/free-study"
import { localDate } from "../src/lib/brand/week"

const pool=new Pool({
  connectionString:process.env.DATABASE_URL,max:1,connectionTimeoutMillis:5000,
  options:"-c default_transaction_read_only=on -c statement_timeout=10000"
})
const render=(view:ReactElement)=>{
  if(!renderToStaticMarkup(view).includes('class="ub-brief"'))throw Error()
}
let stage="connect"
try{
  if(!process.env.DATABASE_URL||(await pool.query("SHOW transaction_read_only")).rows[0]?.transaction_read_only!=="on")throw Error()
  const now=new Date(),week=currentWeek(now),today=localDate(now)
  stage="brands"
  const {rows}=await pool.query<{owner:string;brand:string;name:string;website:string;notes:string}>(`
    SELECT w.owner_user_id AS owner,b.id AS brand,COALESCE(p.name,'UNDA Social') AS name,
      COALESCE(p.website,'') AS website,COALESCE(p.notes,'') AS notes
    FROM brands b JOIN workspaces w ON w.id=b.workspace_id
    LEFT JOIN brand_profiles p ON p.brand_id=b.id
    WHERE NOT COALESCE(p.archived,false) AND EXISTS (
      SELECT 1 FROM billing_access c WHERE c.workspace_id=w.id AND c.state='approved'
        AND c.demo_refund_at IS NULL AND c.demo_expired_at IS NULL AND c.cycle_end>now())
    ORDER BY p.updated_at DESC NULLS LAST,b.id LIMIT 4`)
  stage="paid"
  for(const {owner,brand,name,notes,website} of rows){
    const data=await readBriefing(pool,owner,brand,week)
    if(!data)throw Error()
    await overviewActions(pool,owner,brand,week)
    const study=await getFreeStudy(pool,owner)
    render(h(PaidBriefing,{brand,brandName:name,notes,website,study:study?.brandId===brand?study:null,week,today,data}))
  }
  stage="isolation"
  const missing=randomUUID()
  if(await readBriefing(pool,missing,rows[0]?.brand??missing,week)!==null||await getFreeStudy(pool,missing)!==null)throw Error()
  stage="studies"
  const studies=await pool.query<{owner:string}>(`
    SELECT s.owner_id AS owner FROM free_studies s JOIN workspaces w ON w.id=s.workspace_id AND w.owner_user_id=s.owner_id
    WHERE s.status='ready' AND s.result IS NOT NULL ORDER BY s.created_at DESC LIMIT 3`)
  for(const {owner} of studies.rows){
    const study=await getFreeStudy(pool,owner)
    if(!study?.result)throw Error()
    render(h(StudyBriefing,{study}))
  }
  if(!rows.length||!studies.rows.length){
    stage="empty"
    const input={name:"Test",notes:"ვქმნით ავეჯს მცირე ბინებისთვის.",website:""}
    const study:FreeStudy={...input,status:"ready",brandId:missing,error:"",result:initialStudy(input,null,now),
      createdAt:now.toISOString(),durationMs:1,retryAt:null}
    render(h(StudyBriefing,{study}))
    render(h(PaidBriefing,{brand:missing,brandName:input.name,notes:input.notes,website:"",study,week,today,data:null}))
  }
  console.log("BRIEFING_OK")
}catch{
  console.error("BRIEFING_FAILED",stage)
  process.exitCode=1
}finally{await pool.end()}
