import type { Pool } from "pg"
import { randomUUID } from "node:crypto"
import { brandWebsite, siteState, type SiteState } from "../brand/website"
import { brandCount, brandLimit, membership, serialized } from "./orders"
import { ensurePersonalWorkspace } from "../../infrastructure/postgres/workspace-store"
import { currentWeek } from "../../application/dashboard/model"
import { visualUuid } from "../../application/visuals/input"

export type Profile = {id:string;name:string;notes:string;website:string;site_state:SiteState;archived:boolean}
export async function profiles(pool:Pool,owner:string) {
  return (await pool.query<Profile>(`SELECT b.id,coalesce(p.name,'ახალი ბრენდი') AS name,
    coalesce(p.website,'') AS website,CASE WHEN p.website<>'' THEN 'existing' ELSE coalesce(p.site_state,'unknown') END AS site_state,coalesce(p.notes,'') AS notes,coalesce(p.archived,false) AS archived
    FROM workspaces w JOIN brands b ON b.workspace_id=w.id LEFT JOIN brand_profiles p ON p.brand_id=b.id
    WHERE w.owner_user_id=$1 ORDER BY b.created_at,b.id`,[owner])).rows
}
export async function editWorkspace(pool:Pool,owner:string,form:FormData){
  const field=(key:string)=>String(form.get(key)??"").trim()
  const {workspaceId}=await ensurePersonalWorkspace(pool,owner)
  const id=field("id"), action=field("action")
  return serialized(pool,workspaceId,async c=>{
    const m=await membership(c,workspaceId)
    const brand=id?(await c.query(`SELECT b.id,coalesce(p.archived,false) AS archived FROM brands b LEFT JOIN brand_profiles p ON b.id=p.brand_id
      WHERE b.id=$1 AND b.workspace_id=$2 FOR UPDATE OF b`,[id,workspaceId])).rows[0]:null
    if(id&&!brand)return null
    if(process.env.BILLING_MODE!=="flitt-sandbox"&&process.env.NODE_ENV==="production")return null
    if(action==="select")return brand&&!brand.archived?id:null
    if(action==="archive"&&brand&&!brand.archived){
      // Keep a free study attached to its confirmed brand. Existing paid
      // workspaces retain the ability to archive after their term ends.
      if(!m&&(await c.query(`SELECT 1 FROM free_studies s WHERE s.brand_id=$1 AND s.workspace_id=$2
        AND NOT EXISTS(SELECT 1 FROM billing_access c WHERE c.workspace_id=s.workspace_id AND c.cycle_start IS NOT NULL)`,
      [id,workspaceId])).rowCount)return null
      const busy=await c.query(`SELECT 1 FROM social_provider_account_bindings WHERE brand_id=$1 AND binding_status='active' AND connection_status='connected'
        UNION ALL SELECT 1 FROM social_connection_intents WHERE brand_id=$1 AND consumed_at IS NULL AND expires_at>now()`,[id])
      if(busy.rowCount)return null
      return (await c.query("UPDATE brand_profiles SET archived=true WHERE brand_id=$1",[id])).rowCount?id:null
    }
    if(!m)return null
    const nonce=field("creation")
    if(nonce&&!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(nonce))return null
    if(!id&&action==="save"&&nonce){
      const prior=await c.query(`SELECT 1 FROM brands b JOIN brand_profiles p ON b.id=p.brand_id
        WHERE b.workspace_id=$1 AND b.id=$2 AND NOT p.archived AND p.name=$3 AND p.website=$4 AND p.notes=$5`,
        [workspaceId,"brand:"+nonce,field("name"),brandWebsite(field("website")),field("notes")])
      if(prior.rowCount)return "brand:"+nonce
    }
    const max=brandLimit(m)
    if((!brand||action==="restore")&&(await c.query("SELECT 1 FROM personal_offers WHERE workspace_id=$1 AND status='processing'",[workspaceId])).rowCount)return null
    if((!brand||action==="restore")&&await brandCount(c,workspaceId)>=max)return null
    if(action==="restore"&&brand?.archived){
      await c.query("UPDATE brand_profiles SET archived=false WHERE brand_id=$1",[id])
      return id
    }
    if(brand?.archived)return null
    if(["strategy","week","content"].includes(action)&&brand){
      const body=field("body")
      if(!body||body.length>8000)return null
      const reason=field("revision_reason")
      if(reason.length>500||reason.includes("\0"))return null
      if(reason)await c.query("SELECT set_config('unda.editorial_reason',$1,true)",[reason])
      if(action==="content" && form.get("includeVisuals")==="yes"){
        // A missing includeVisuals flag is a text-only client. An explicit
        // empty selection removes images without forgetting their first use.
        const selected=form.getAll("visual")
        if(selected.length>10 || !selected.every(visualUuid))return null
        const visuals=[...new Set(selected.map(value=>value.toLowerCase()))]
        if(visuals.length){
          const owned=await c.query(`SELECT g.id FROM visual_generations g
            JOIN visual_assets a ON a.generation_id=g.id
            WHERE g.workspace_id=$1 AND g.brand_id=$2 AND g.status='succeeded'
              AND g.id=ANY($3::uuid[]) FOR UPDATE OF g`,[workspaceId,id,visuals])
          if(owned.rowCount!==visuals.length)return null
        }
        await c.query(`INSERT INTO brand_work_notes(brand_id,section,period,body,visuals)
          VALUES($1,'content',$2,$3,$4::text[]) ON CONFLICT(brand_id,section,period)
          DO UPDATE SET body=excluded.body,visuals=excluded.visuals,updated_at=now()`,
          [id,currentWeek(),body,visuals])
        if(visuals.length){
          await c.query(`UPDATE visual_generations g SET metadata=g.metadata ||
              jsonb_build_object('firstAttachedAt',now(),'firstAttachedBrandId',g.brand_id)
            WHERE g.workspace_id=$1 AND g.brand_id=$2 AND g.status='succeeded'
              AND g.id=ANY($3::uuid[]) AND NOT (g.metadata ? 'firstAttachedAt')`,[workspaceId,id,visuals])
        }
        return id
      }
      await c.query(`INSERT INTO brand_work_notes(brand_id,section,period,body) VALUES($1,$2,$3,$4)
        ON CONFLICT(brand_id,section,period) DO UPDATE SET body=excluded.body,updated_at=now()`,
        [id,action,action==="strategy"?"all":currentWeek(),body])
      return id
    }
    if(action!=="save")return null
    const name=field("name"), website=brandWebsite(field("website")), notes=field("notes")
    if(!name||name.length>100||website===null||notes.length>1400)return null
    const state=siteState(field("site_state"),website)
    if(!state)return null
    const target=id||"brand:"+(nonce||randomUUID())
    if(!brand){
      const {rows:[count]}=await c.query("SELECT count(*)::int AS n FROM brands WHERE workspace_id=$1",[workspaceId])
      if(count.n>=50)return null
      await c.query("INSERT INTO brands(id,created_at,workspace_id) VALUES($1,now(),$2)",[target,workspaceId])
    }
    await c.query(`INSERT INTO brand_profiles(brand_id,name,website,notes,site_state) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(brand_id) DO UPDATE SET name=excluded.name,website=excluded.website,site_state=excluded.site_state,notes=excluded.notes,updated_at=now()`,
      [target,name,website,notes,state])
    return target
  })
}
