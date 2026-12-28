import { createHash } from "node:crypto"
import type {Pool,PoolClient} from "pg"
import { materialDocument, growthDocument, type MaterialView, type Materials } from "../../lib/brand/materials"
import type { StrategyCouncil } from "../../blueprints/social/strategy/council"
import { studioProfile } from "./studio-access"

export class MaterialConflict extends Error {}

export async function ownerCorrection(db: Pool | PoolClient, owner:string, brand:string) {
  const row=await db.query<{body:string;revision:number;at:Date}>(`
    SELECT m.body,m.revision,m.created_at at FROM brand_material_revisions m
    JOIN brands b ON b.id=m.brand_id JOIN workspaces w ON w.id=b.workspace_id
    JOIN brand_profiles p ON p.brand_id=b.id AND NOT p.archived
    WHERE b.id=$2 AND w.owner_user_id=$1 AND m.actor_id=$1
    ORDER BY m.revision DESC LIMIT 1`,[owner,brand])
  const c=row.rows[0]
  return c?.body ? {key:"correction",title:"მფლობელის დაზუსტება · "+c.revision, text:c.body,capturedAt:c.at.toISOString(),url:null} : null
}

export async function readMaterials(db:Pool | PoolClient,owner:string,brand:string):Promise<MaterialView|null>{
  if(!await studioProfile(db,owner,brand))return null
  const result=await db.query<Materials & {previous:MaterialView["previous"];council:StrategyCouncil|null;phase:string}>(`
    SELECT bp.name,bp.website,bp.notes,bp.updated_at AS created,ps.observed_at AS observed,ps.snapshot AS site,
      (SELECT jsonb_build_object('revision',s.revision,'at',s.updated_at,'status',s.status,'payload',s.payload)
       FROM brand_discovery_sessions s WHERE s.brand_id=b.id AND s.owner_user_id=$1 AND s.status IN ('ready','confirmed')
         AND s.payload->>'studioReverted' IS DISTINCT FROM 'true'
       ORDER BY s.updated_at DESC LIMIT 1) AS study,
      COALESCE((SELECT jsonb_agg(rev ORDER BY rev.revision DESC) FROM (
        SELECT m.revision,m.body,m.created_at AS at FROM brand_material_revisions m WHERE m.brand_id=b.id AND m.actor_id=$1
        ORDER BY m.revision DESC LIMIT 6) rev),'[]') AS previous,
      COALESCE((SELECT jsonb_agg(asset ORDER BY asset.at DESC) FROM (
        SELECT * FROM (
          SELECT v.id,v.title,v.created_at AS at,'ვიდეო' AS kind FROM brand_videos v WHERE v.owner_id=$1 AND v.brand_id=b.id
          UNION ALL
          SELECT g.id,g.aspect_ratio AS title,g.created_at AS at,'გენერირებული გამოსახულება' AS kind
          FROM visual_generations g JOIN visual_assets a ON a.generation_id=g.id
          WHERE g.brand_id=b.id AND g.workspace_id=w.id AND g.status='succeeded'
        ) media ORDER BY media.at DESC,media.id LIMIT 30) asset),'[]') AS originals,
      advice.council,advice.phase
    FROM brand_profiles bp JOIN brands b ON b.id=bp.brand_id JOIN workspaces w ON w.id=b.workspace_id
    LEFT JOIN brand_portrait_sites ps ON ps.brand_id=b.id
    LEFT JOIN LATERAL (SELECT s.payload->'council' AS council,s.status AS phase FROM social_strategies s
      WHERE s.owner_user_id=$1 AND s.brand_id=b.id AND s.status IN ('proposed','approved')
      AND s.payload->>'studioReverted' IS DISTINCT FROM 'true'
      ORDER BY s.revision DESC LIMIT 1) advice ON true
    WHERE b.id=$2 AND w.owner_user_id=$1 AND NOT bp.archived`,[owner,brand])
  const row=result.rows[0]
  if(!row)return null
  const [correction,...previous]=row.previous
  const markdown=materialDocument({...row,created:new Date(row.created).toISOString(),
    observed:row.observed?new Date(row.observed).toISOString():null,correction:correction??null})
  const version=createHash("sha256").update(JSON.stringify([owner,brand,markdown,correction])).digest("hex")
  return {body:correction?.body??"",version,markdown,growth:growthDocument(row.name,row.council,row.phase),previous}
}

export async function editMaterials(pool:Pool,owner:string,brand:string,body:string,expected:string){
  const db=await pool.connect()
  try{
    await db.query("BEGIN")
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))",["brand-confirm:"+brand])
    const before=await readMaterials(db,owner,brand)
    if(!before || before.version!==expected)throw new MaterialConflict()
    const next=body.trim()
    if(before.body!==next) {
      const saved=await db.query(`INSERT INTO brand_material_revisions(brand_id,revision,actor_id,body,basis)
        SELECT b.id,COALESCE((SELECT max(revision)+1 FROM brand_material_revisions WHERE brand_id=b.id),1),$1,$3,$4
        FROM brands b JOIN workspaces w ON w.id=b.workspace_id JOIN brand_profiles bp ON bp.brand_id=b.id
        WHERE w.owner_user_id=$1 AND b.id=$2 AND NOT bp.archived`,[owner,brand,next,expected])
      if(!saved.rowCount)throw new MaterialConflict()
    }
    const after=await readMaterials(db,owner,brand)
    if(!after)throw new MaterialConflict()
    await db.query("COMMIT")
    return after
  } catch(e) {
    await db.query("ROLLBACK")
    throw e
  } finally {db.release()}
}
