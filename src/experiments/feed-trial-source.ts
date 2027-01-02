import type { PoolClient } from "pg"
import { isWeek } from "../application/dashboard/model"
import { compileBrandKnowledge } from "../blueprints/social/brand-discovery/knowledge"
import type { BrandDossier } from "../blueprints/social/brand-discovery/model"
import { copiedRemarks, privateBrandText, prose } from "../blueprints/social/shared-reference"
import type { ChannelStudy } from "../blueprints/social/strategy/channel-study"
import type { PostChannel } from "../blueprints/social/weekly-planning/posts"
import { SOCIAL_CHANNELS } from "../core/domain/operating-policy"
import { channelAccounts } from "../infrastructure/postgres/channel-accounts"
import { channelKey } from "../infrastructure/postgres/channel-study"
import { freshBrand } from "../infrastructure/postgres/studio-fresh"
import { studioProfile } from "../infrastructure/postgres/studio-access"

type TrialSource = {
  dossier?: Pick<BrandDossier,"sessionId" | "revision">
  ownerId: string; brandId: string; runId: string; sourceWeek: string; name: string
  channels: PostChannel[]; research: unknown; context: Partial<Record<PostChannel,unknown>>; videoPaused: boolean
}
type Snapshot = { runId: string; sourceWeek: string; videoPaused: boolean; basis: BrandDossier; study: ChannelStudy | null }
type Accounts = Awaited<ReturnType<typeof channelAccounts>>
class SourceError extends Error {}

// Expose only a fixed query name and SQLSTATE to the private runner.
async function checked<T>(stage: string, query: Promise<T>) {
  try { return await query } catch (error) {
    const code = (error as {code?:unknown} | null)?.code
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code))
      throw new SourceError(`TRIAL_${stage}_${code}`)
    throw error
  }
}

// Resolve the private trial owner before looking up the requested brand. A
// matching URL on a different account cannot confer access or break a tie.
const host = (column: string) => `regexp_replace(split_part(regexp_replace(lower(trim(${column})),'^https?://',''),'/',1),'^www[.]','')`
const profiles = `FROM brand_profiles p JOIN brands b ON b.id=p.brand_id
  JOIN workspaces w ON w.id=b.workspace_id WHERE NOT p.archived`
const domains = (site: string) => site === "agro-trade.ge" ? [site,"new.agro-trade.ge"] : [site]
async function scope(client: PoolClient, site: string) {
  const anchor = await client.query<{ownerId:string; brandId:string}>(`
    SELECT w.owner_user_id AS "ownerId",b.id AS "brandId" ${profiles}
    AND b.id=$1 AND ${host("p.website")}='rodo.ge' LIMIT 2`,[freshBrand])
  if (anchor.rows.length !== 1) throw new SourceError("TRIAL_OWNER")
  const { ownerId, brandId: rodo } = anchor.rows[0]!
  const targets = await client.query<{brandId:string}>(`
    SELECT b.id AS "brandId" ${profiles} AND w.owner_user_id=$1 AND ${host("p.website")}=ANY($2::text[])
      AND ($3::text IS NULL OR b.id=$3)`, [ownerId,domains(site),site === "rodo.ge" ? freshBrand : null])
  if (!targets.rows.length) throw new SourceError("TRIAL_MISSING_PROFILE")
  if (targets.rows.length > 1 && site !== "agro-trade.ge") throw new SourceError("TRIAL_AMBIGUOUS_PROFILE")
  if (site === "rodo.ge" && (rodo !== freshBrand || targets.rows[0]?.brandId !== freshBrand))
    throw new SourceError("TRIAL_OWNER")
  return {ownerId,targets:targets.rows}
}

const projection = `jsonb_build_object(
  'input',p.data->'input','sources',p.data->'sources','evidence',p.data->'evidence',
  'understanding',p.data->'understanding','feedback',p.data->'feedback',
  'hypotheses',p.data->'hypotheses','ownerResponses',p.data->'ownerResponses')`
const researched = `jsonb_typeof(p.data->'understanding')='object' AND jsonb_typeof(p.data->'sources')='array'
  AND jsonb_typeof(p.data->'evidence')='array' AND p.data->'evidence'<>'[]'::jsonb
  AND ${host("p.data#>>'{input,website}'")}=ANY($3::text[])`

// Read only a confirmed basis attached to this owner's approved strategy.
// Notes stay here as a denylist for copied lines. No objective, previous
// proposal, order, experiment response, shared idea bank or price ledger.
async function snapshot(client: PoolClient, owner: string, brand: string, site: string) {
  const { rows } = await client.query<Snapshot>(`
    SELECT r.id AS "runId",to_char(r.week_start,'YYYY-MM-DD') AS "sourceWeek",
      r.payload#>>'{production,videoPaused}'='true' AS "videoPaused",
      s.payload->'channelStudy' AS study,
      jsonb_build_object('sessionId',d.session_id,'revision',d.revision,
        'confirmedAt',r.payload#>>'{basis,confirmedAt}','payload',${projection}) AS basis
    FROM weekly_planning_runs r
    JOIN social_strategies s ON s.id::text=r.payload#>>'{socialStrategy,id}'
      AND s.brand_id=r.brand_id AND s.owner_user_id=r.owner_user_id AND s.status='approved'
    JOIN brand_dossiers d ON d.brand_id=r.brand_id AND d.confirmed_by=r.owner_user_id
      AND d.session_id::text=r.payload#>>'{basis,sessionId}' AND d.revision::text=r.payload#>>'{basis,revision}'
      AND d.session_id::text=s.payload#>>'{basis,sessionId}' AND d.revision::text=s.payload#>>'{basis,revision}'
    CROSS JOIN LATERAL (SELECT r.payload#>'{basis,payload}' AS data) p
    WHERE r.owner_user_id=$1 AND r.brand_id=$2 AND r.status IN ('ready','approved') AND r.step='ready'
      AND ${researched}
    ORDER BY r.week_start DESC,r.version DESC LIMIT 1`, [owner,brand,domains(site)])
  const row = rows[0]
  if (row && (!row.runId || !isWeek(row.sourceWeek))) throw new SourceError("TRIAL_MISSING_STUDY")
  return row
}

// No usable week. Never reach past a newer dossier or treat a draft session
// as approved. Raw same-site evidence is used only by compileBrandKnowledge.
async function confirmed(client: PoolClient, owner: string, brand: string, site: string): Promise<Snapshot> {
  const { rows } = await client.query<{basis:BrandDossier;study:ChannelStudy|null}>(`
    SELECT jsonb_build_object('sessionId',d.session_id,'revision',d.revision,
      'confirmedAt',d.confirmed_at,'payload',${projection}) AS basis,
      s.payload->'channelStudy' AS study
    FROM brand_dossiers d JOIN brand_discovery_sessions x
      ON x.id=d.session_id AND x.brand_id=d.brand_id AND x.owner_user_id=d.confirmed_by
      AND x.status='confirmed' AND x.revision=d.revision
    LEFT JOIN social_strategies s ON s.brand_id=d.brand_id AND s.owner_user_id=d.confirmed_by
      AND s.status='approved' AND s.payload#>>'{basis,sessionId}'=d.session_id::text
      AND s.payload#>>'{basis,revision}'=d.revision::text
    CROSS JOIN LATERAL (SELECT d.payload AS data) p
    WHERE d.confirmed_by=$1 AND d.brand_id=$2
      AND d.id=(SELECT max(n.id) FROM brand_dossiers n WHERE n.brand_id=d.brand_id)
      AND ${researched}`, [owner,brand,domains(site)])
  const row = rows[0]
  if (rows.length !== 1 || !row?.basis?.sessionId || !Number.isSafeInteger(row.basis.revision) || row.basis.revision < 1)
    throw new SourceError("TRIAL_MISSING_STUDY")
  // Match the ISO timestamps used by the studio's approved channel fingerprint.
  const basis = {...row.basis,confirmedAt:new Date(row.basis.confirmedAt).toISOString()}
  return {runId:"",sourceWeek:"",videoPaused:false,basis,study:row.study}
}

// Earlier titles are a repetition check only, never proof of publication.
// Exclude all attempts for the source week, including abandoned replans.
async function history(client: PoolClient, owner: string, brand: string, run: string) {
  return (await client.query<{week:string; channel:PostChannel; title:string; format:string}>(`
    WITH earlier AS (
      SELECT DISTINCT ON (r.week_start) r.week_start,p.payload#>'{outline,posts}' AS posts
      FROM weekly_planning_runs r JOIN weekly_post_batches p ON p.run_id=r.id
      JOIN weekly_planning_runs cur ON cur.id=$3 AND cur.owner_user_id=r.owner_user_id AND cur.brand_id=r.brand_id
      WHERE r.owner_user_id=$1 AND r.brand_id=$2 AND r.status IN ('ready','approved') AND p.status='ready'
        AND r.week_start<cur.week_start AND r.week_start>=cur.week_start-28
        AND jsonb_typeof(p.payload#>'{outline,posts}')='array'
        AND NOT EXISTS (SELECT 1 FROM brand_discovery_events e WHERE e.session_id::text=cur.payload#>>'{basis,sessionId}'
          AND e.kind='studio-fresh' AND r.created_at<e.created_at)
      ORDER BY r.week_start DESC,r.version DESC LIMIT 3
    )
    SELECT to_char(week_start,'YYYY-MM-DD') AS week,c->>'channel' AS channel,
      post->>'title' AS title,post->>'format' AS format
    FROM earlier CROSS JOIN LATERAL jsonb_array_elements(posts) post
    CROSS JOIN LATERAL jsonb_array_elements(post->'channels') c ORDER BY week_start DESC`, [owner,brand,run])).rows
}

// Local samples only. accountEvidence would make remote requests. Respect
// the live analytics permission and never associate a count with a draft.
async function measured(client: PoolClient, owner: string, brand: string, channel: PostChannel, accounts: Accounts) {
  const allowed = accounts.filter(a => a.channel === channel && a.allowed)
  if (!allowed.length) return []
  const direct = allowed.filter(a => a.provider === "meta-direct").map(a => a.account)
  const bindings = allowed.filter(a => a.provider !== "meta-direct").map(a => a.id)
  const { rows } = await client.query<{at:Date; metrics:Record<string,unknown>}>(`
    WITH latest AS (
      SELECT DISTINCT ON (a.provider_binding_id,a.provider_publication_ref) a.observed_at AS at,
        jsonb_build_object('likes',a.likes,'comments',a.comments,'shares',a.shares,'saves',a.saves,
          'reach',a.reach,'views',a.views,'impressions',a.impressions,'clicks',a.clicks) AS metrics
      FROM social_post_analytics a JOIN social_provider_account_bindings b ON b.id=a.provider_binding_id
      WHERE b.brand_id=$2 AND b.channel=$3 AND b.id=ANY($5::text[])
      ORDER BY a.provider_binding_id,a.provider_publication_ref,a.provider_updated_at DESC
    )
    SELECT at,metrics FROM latest
    UNION ALL SELECT p.measured_at,p.result FROM facebook_posts p JOIN facebook_spaces f ON f.space=p.space
      WHERE f.owner_id=$1 AND f.brand_id=$2 AND $3='facebook' AND f.expires_at IS NULL
        AND p.page->>'id'=f.page->>'id' AND f.page->>'id'=ANY($4::text[])
        AND p.status='published' AND p.measured_at IS NOT NULL
    UNION ALL SELECT measured_at,results FROM direct_channel_jobs
      WHERE owner_id=$1 AND brand_id=$2 AND channel=$3 AND destination_id=ANY($4::text[])
        AND state='published' AND measured_at IS NOT NULL
    ORDER BY at DESC LIMIT 4`, [owner,brand,channel,direct,bindings])
  const keys = ["likes","comments","shares","saved","saves","reach","views","impressions","reactions","clicks"]
  return rows.flatMap(({at,metrics}) => {
    const counts = Object.fromEntries(Object.entries(metrics ?? {}).filter(([key,n]) =>
      keys.includes(key) && typeof n === "number" && Number.isSafeInteger(n) && n >= 0))
    return Object.keys(counts).length ? [{measuredAt:at.toISOString(),counts}] : []
  })
}

async function candidate(client: PoolClient, site: string, ownerId: string, brandId: string) {
  const profile = await checked("ACCESS",studioProfile(client,ownerId,brandId))
  if (!profile) throw new SourceError("TRIAL_ACCESS")
  const accounts = await checked("CHANNELS",channelAccounts(client,ownerId,brandId))
  const channels = SOCIAL_CHANNELS.filter(c => accounts.some(a => a.channel === c))
  if (!channels.length) throw new SourceError("TRIAL_NO_CHANNELS")
  const snapshotData = await checked("SOURCE",snapshot(client,ownerId,brandId,site))
    ?? await checked("DOSSIER",confirmed(client,ownerId,brandId,site))
  const {basis} = snapshotData
  const knowledge = compileBrandKnowledge(basis.payload)
  if (!knowledge) throw new SourceError("TRIAL_MISSING_RESEARCH")
  const notes = [profile.notes,...privateBrandText(basis.payload)]
  function clean(value?: string | null, limit = 500) {
    if (typeof value !== "string" || /\p{Sc}|\d\s*(?:GEL|USD|EUR|ლარ)|(?:GEL|USD|EUR)\s*\d/iu.test(value)) return
    return prose(copiedRemarks(notes,[value]))(value,limit)
  }
  const name = prose([])(profile.name,140) ?? site
  const facts = knowledge.observations.flatMap(({origin,kind,statement,observedOn}) =>
    origin === "website" && clean(statement) ? [{kind,statement,observedOn}] : [])
  if (!facts.length) throw new SourceError("TRIAL_MISSING_RESEARCH")
  const research = {
    name,site,summary:clean(knowledge.interpretation.summary),facts,
    positioning:clean(knowledge.interpretation.positioning),
    voice:knowledge.voice.traits.flatMap(line => clean(line) ?? []),
    readerHypotheses:knowledge.experience.flatMap(({person,situation,before,during,after,alternative}) =>
      clean(person) && clean(situation) ? [{person,situation,before:clean(before),during:clean(during),
        after:clean(after),alternative:clean(alternative)}] : []),
  }
  return {brandId,accounts,channels,snapshotData,name,research,clean}
}

async function read(client: PoolClient, site: string): Promise<TrialSource> {
  const {ownerId,targets} = await checked("SCOPE",scope(client,site))
  // The former and current Agro hosts can coexist. Only a unique, currently
  // connected profile with authorized, verified research may be selected.
  let match: Awaited<ReturnType<typeof candidate>> | undefined
  for (const {brandId} of targets) {
    try {
      const next = await candidate(client,site,ownerId,brandId)
      if (match) throw new SourceError("TRIAL_AMBIGUOUS_PROFILE")
      match = next
    } catch (error) {
      if (targets.length === 1 || !(error instanceof SourceError) ||
          !["TRIAL_NO_CHANNELS","TRIAL_ACCESS","TRIAL_MISSING_RESEARCH","TRIAL_MISSING_STUDY"].includes(error.message)) throw error
    }
  }
  if (!match) throw new SourceError("TRIAL_NO_ELIGIBLE_PROFILE")
  const {brandId,accounts,channels,snapshotData,name,research,clean} = match
  const {runId,sourceWeek,basis,study,videoPaused} = snapshotData
  const past = runId ? await checked("HISTORY",history(client,ownerId,brandId,runId)) : []
  // A rotated grant invalidates the prior account interpretation, even when
  // the new destination has the same network name. Keep current channels.
  const current = study?.status === "ready" && study.key === channelKey(basis,accounts)
  const context: TrialSource["context"] = {}
  for (const channel of channels) {
    const report = current && study.active.includes(channel)
      ? study.reports.find(r => r.channel === channel && r.connected) : undefined
    context[channel] = {
      study:report && {summary:clean(report.summary,1200),evidence:clean(report.evidence,1200),unknown:clean(report.unknown,800)},
      priorPlansOnly:past.filter(p => p.channel === channel && isWeek(p.week) && p.week < sourceWeek && clean(p.title,200))
        .slice(0,5).map(({week,title,format}) => ({week,title,format:clean(format,20)})),
      measuredPosts:await checked("METRICS",measured(client,ownerId,brandId,channel,accounts)),
    }
  }
  return {ownerId,brandId,runId,sourceWeek,name,channels,research,context,videoPaused:videoPaused === true,
    ...(!runId ? {dossier:{sessionId:basis.sessionId,revision:basis.revision}} : {})}
}

/** Dedicated service connection. Finish the entire snapshot before any model call. */
export async function loadTrialSource(client: PoolClient, site: string): Promise<TrialSource> {
  if (!["rodo.ge","agro-trade.ge","unda.pro"].includes(site)) throw new SourceError("TRIAL_INVALID_SITE")
  try {
    await checked("BEGIN",client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"))
    const source = await read(client,site)
    await checked("COMMIT",client.query("COMMIT"))
    return source
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {})
    throw error instanceof SourceError ? error : new SourceError("TRIAL_SOURCE_ERROR")
  }
}
