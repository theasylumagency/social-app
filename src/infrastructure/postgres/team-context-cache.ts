import { reviewSummary } from "../../application/team/shared-assistant"
import type { Pool } from "pg"
import type { ContextSource } from "../../application/team/context-documents"
import type { StrategyPayload } from "../../blueprints/social/strategy/model"
import type { PlanningRun } from "../../blueprints/social/weekly-planning/model"
import { permittedPostChannels } from "../../application/weekly-planning/channel-plan"
import { prepareContext, type CachedPart, type ContextCache, type PreparedContext } from "../models/team-context"

export function contextCache(pool:Pool,owner:string,brand:string):ContextCache {
  return {
    async read(keys) {
      const result=await pool.query<CachedPart>(`
        SELECT c.slot,c.fingerprint,c.content
        FROM brands b JOIN workspaces w ON w.id=b.workspace_id
        LEFT JOIN team_context_cache c ON c.owner_id=w.owner_user_id AND c.brand_id=b.id
          AND c.fingerprint=ANY($3::text[]) AND c.expires_at>now()
        WHERE w.owner_user_id=$1 AND b.id=$2`,[owner,brand,keys.map(k=>k.fingerprint)])
      if(!result.rowCount)throw Error("Unowned context")
      return result.rows.filter(row=>!!row.slot)
    },
    async write(entries) {
      if(!entries.length)return
      // Recheck ownership on the write. Immutable keys fence late workers.
      // Conflicting writers may only renew an expired entry.
      await pool.query(`
        WITH expired AS (
          DELETE FROM team_context_cache WHERE ctid IN
            (SELECT ctid FROM team_context_cache WHERE expires_at<=now()
             AND owner_id=$1 AND brand_id=$2 AND NOT (fingerprint=ANY($3::text[]))
             ORDER BY expires_at LIMIT 100)
        )
        INSERT INTO team_context_cache(owner_id,brand_id,slot,fingerprint,content)
        SELECT $1,$2,p.slot,p.fingerprint,p.content
        FROM jsonb_to_recordset($4::jsonb) AS p(slot text,fingerprint text,content text)
        WHERE EXISTS(SELECT 1 FROM brands b JOIN workspaces w ON w.id=b.workspace_id
          WHERE w.owner_user_id=$1 AND b.id=$2)
        ON CONFLICT(owner_id,brand_id,slot,fingerprint) DO UPDATE
          SET created_at=now(),expires_at=excluded.expires_at,content=excluded.content
          WHERE team_context_cache.expires_at<=now()`,
        [owner,brand,entries.map(e=>e.fingerprint),JSON.stringify(entries)])
    },
  }
}

// Share one promise only within this validated lease. A new job gets a fresh
// authorization check and resolves immutable document versions independently.
export function contextLoader(pool:Pool,owner:string,brand:string,source:ContextSource) {
  let pending: Promise<PreparedContext> | undefined
  return ()=>pending ??= prepareContext(owner,brand,source,contextCache(pool,owner,brand))
}
export function weeklyContext(pool:Pool,run:PlanningRun) {
  const {ownerId,brandId,payload:{basis,socialStrategy:strategy}}=run
  const cache=contextCache(pool,ownerId,brandId)
  async function load() {
    if(!strategy || strategy.status!=="approved")return prepareContext(ownerId,brandId,{basis,active:[]},cache)
    // The planning snapshot intentionally omits the director's conversation.
    // Recover only comparison strings, so a copied owner remark cannot become
    // shareable simply because this worker received a redacted snapshot.
    const {rows}=await pool.query<{remarks:string[]}>(`
      SELECT ARRAY[s.payload->>'comment'] ||
        ARRAY(SELECT t->>'question' FROM jsonb_array_elements(coalesce(s.payload->'conversation','[]')) t) ||
        ARRAY(SELECT n->>'statement' FROM jsonb_array_elements(coalesce(s.payload#>'{council,clarification,notes}','[]')) n)
        AS remarks FROM social_strategies s JOIN brands b ON b.id=s.brand_id JOIN workspaces w ON w.id=b.workspace_id
        WHERE w.owner_user_id=$1 AND s.owner_user_id=$1 AND s.brand_id=$2 AND s.id=$3 AND s.revision=$4
          AND s.status='approved'`,[ownerId,brandId,strategy.id,strategy.revision])
    if(!rows[0])return prepareContext(ownerId,brandId,{basis,active:[]},cache)
    const payload:StrategyPayload={...strategy.payload,comment:[strategy.payload.comment,...rows[0].remarks].filter(Boolean).join("\n")}
    return prepareContext(ownerId,brandId,{basis,strategy:{...strategy,payload},active:permittedPostChannels(run),weekly:run},cache)
  }
  let pending:Promise<PreparedContext>|undefined
  return ()=>pending ??= load().then(context=>({
    ...context,siteReview:reviewSummary(basis.payload,run.payload.sourceRefresh),
  }))
}
