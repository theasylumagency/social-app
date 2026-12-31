import type { Pool, PoolClient } from "pg"
import type { BrandDossier } from "../../blueprints/social/brand-discovery/model"
import type { PlanningRun } from "../../blueprints/social/weekly-planning/model"

// Read-through projection for the outline checker only. Never persist this run
// or attach the unabridged discovery document to a planning response.
export async function confirmedBasis(db:Pool|PoolClient, run:PlanningRun):Promise<BrandDossier> {
  const basis = run.payload.basis
  const {rows:[row]} = await db.query<{session_id:string;revision:number;confirmed_at:Date;payload:BrandDossier["payload"]}>(
    `SELECT d.session_id,d.revision,d.confirmed_at,d.payload FROM brand_dossiers d
     JOIN brands b ON b.id=d.brand_id JOIN workspaces w ON w.id=b.workspace_id
     WHERE w.owner_user_id=$1 AND b.id=$2 ORDER BY d.id DESC LIMIT 1`, [run.ownerId,run.brandId])
  if (!row || row.session_id!==basis.sessionId || row.revision!==basis.revision ||
      row.confirmed_at.toISOString()!==basis.confirmedAt || row.payload.input.website!==basis.payload.input.website)
    throw Error("Brand research changed during outline verification")
  return {...basis,payload:row.payload}
}

export async function hydrateOutlineRun(db:Pool|PoolClient, run:PlanningRun):Promise<PlanningRun> {
  const {payload:approved}=await confirmedBasis(db,run)
  const basis=run.payload.basis
  const payload={...basis.payload,sources:approved.sources,
    ...(approved.presentation ? {presentation:approved.presentation} : {})}
  return {...run,payload:{...run.payload,basis:{...basis,payload}}}
}
