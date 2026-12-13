import { subscribed } from "../brand/access"
import { randomUUID } from "node:crypto"
import type { Pool,PoolClient } from "pg"
import { ensurePersonalWorkspace } from "../../infrastructure/postgres/workspace-store"
import { domain, inspect, type Snapshot } from "./website"

export type DocumentRow={id:string;domain:string;snapshot:Snapshot;source:"guest"|"bonus";created_at:Date}
export type Visitor={browser:string;network:string}
const WEEK="interval '7 days'"
export async function homeState(pool:Pool,user:string){
  const {workspaceId}=await ensurePersonalWorkspace(pool,user)
  const list=await pool.query<DocumentRow>("SELECT * FROM business_previews WHERE workspace_id=$1 ORDER BY created_at DESC",[workspaceId])
  return {list:list.rows,remaining:Math.max(0,2-list.rows.filter(x=>x.source==="bonus").length)}
}
// Access expires in SQL even while the site is idle. Remove stale anonymous data on subsequent traffic.
let nextSweep=0
export async function purgeGuests(pool:Pool){
  await pool.query("DELETE FROM preview_visits WHERE expires_at<=now()")
  await pool.query("DELETE FROM business_previews WHERE workspace_id IS NULL AND created_at<=now()-interval '7 days'")
}
export async function getPending(db:Pool|PoolClient,browser:string) {
  if("connect" in db && !("release" in db) && Date.now()>=nextSweep){
    nextSweep=Date.now()+3600000
    await purgeGuests(db)
  }
  return (await db.query<DocumentRow>(`SELECT d.* FROM business_previews d JOIN preview_visits v ON v.pending_id=d.id
    WHERE v.browser_hash=$1 AND v.expires_at>now() AND d.workspace_id IS NULL`,[browser])).rows[0]
}

async function locked<T>(pool:Pool,keys:string[],doWork:(db:PoolClient)=>Promise<T>){
  const db=await pool.connect()
  try{
    await db.query("BEGIN")
    await db.query("SET LOCAL lock_timeout='10s'")
    for(const key of keys.sort()) await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["UNDA:preview:"+key])
    const result=await doWork(db)
    await db.query("COMMIT")
    return result
  }catch(error){await db.query("ROLLBACK");throw error}
  finally{db.release()}
}
export async function preview(pool:Pool,user:string|null,visitor:Visitor,input:string,reader=inspect){
  const host=domain(input)
  const workspace=user?(await ensurePersonalWorkspace(pool,user)).workspaceId:null
  return locked(pool,workspace?[workspace]:[visitor.browser,visitor.network],async db=>{
    if(workspace){
      if(user&&await subscribed(db,user))throw Error("quota")
      const docs=await db.query<DocumentRow>("SELECT * FROM business_previews WHERE workspace_id=$1",[workspace])
      const existing=docs.rows.find(x=>x.domain===host)
      if(existing)return existing.id
      if(docs.rows.filter(x=>x.source==="bonus").length>=2)throw Error("quota")
    }else{
      const old=await getPending(db,visitor.browser)
      if(old?.domain===host)return old.id
      const limits=await db.query(`SELECT 1 FROM preview_visits WHERE expires_at>now() AND
        (browser_hash=$1 OR network_hash=$2) AND (browser_hash=$1 OR
        (SELECT count(*) FROM preview_visits WHERE network_hash=$2 AND expires_at>now())>=5) LIMIT 1`,
        [visitor.browser,visitor.network])
      if(limits.rowCount)throw Error("quota")
    }
    const data=await reader(input)
    const id=randomUUID()
    await db.query("INSERT INTO business_previews(id,workspace_id,domain,source,snapshot) VALUES($1,$2,$3,$4,$5)",
      [id,workspace,host,workspace?"bonus":"guest",data])
    if(!workspace)await db.query(`INSERT INTO preview_visits(browser_hash,network_hash,pending_id,expires_at)
        VALUES($1,$2,$3,now()+${WEEK}) ON CONFLICT(browser_hash) DO UPDATE SET
        network_hash=excluded.network_hash,pending_id=excluded.pending_id,expires_at=excluded.expires_at`,
        [visitor.browser,visitor.network,id])
    return id
  })
}
// The capability is a random HttpOnly cookie, never an id in a shared URL or an IP address.
export async function claim(pool:Pool,user:string,browser:string,id:string){
  const {workspaceId}=await ensurePersonalWorkspace(pool,user)
  return locked(pool,[workspaceId,browser],async db=>{
    const item=await getPending(db,browser)
    if(!item||item.id!==id)throw Error("stale")
    const previous=await db.query<{id:string}>("SELECT id FROM business_previews WHERE workspace_id=$1 AND domain=$2",[workspaceId,item.domain])
    const existing=previous.rows[0]?.id
    if(!existing)await db.query("UPDATE business_previews SET workspace_id=$1 WHERE id=$2 AND workspace_id IS NULL",[workspaceId,id])
    await db.query("UPDATE preview_visits SET pending_id=NULL WHERE browser_hash=$1",[browser])
    if(existing)await db.query("DELETE FROM business_previews WHERE id=$1 AND workspace_id IS NULL",[id])
    return existing??id
  })
}
