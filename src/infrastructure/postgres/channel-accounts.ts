import type { Pool, PoolClient } from "pg"
import { shift, utcDate, windowData } from "../../application/analytics/brand-overview"
import type { Network } from "../../blueprints/social/strategy/channel-study"
import { createZernioClient } from "../zernio/client"
import { readZernioEnvironment } from "../zernio/environment"
import { brandReport } from "../zernio/brand-overview"
import { createConnectionContextCipher } from "../zernio/connection-context"
import { createFacebook, type FacebookPage } from "../meta/facebook"
import { memberPilot } from "../meta/channel-config"
import { readPageGrant } from "./facebook-store"
import { instagramResearch } from "../meta/instagram"
import { readInstagramGrant } from "./channel-store"
import type { AccountScope } from "./overview-store"

type Connection = AccountScope & { channel: Network; provider: string; url: string | null; since: string | null }

/** A recorded URL, historical binding or expired reviewer session is not a connection.
 * Never fetch credential columns. Provider identifiers stay in this layer. */
export async function channelAccounts(db: Pool | PoolClient, owner: string, brand: string) {
  return (await db.query<Connection>(`
    WITH owned AS (
      SELECT b.id FROM brands b JOIN workspaces w ON w.id=b.workspace_id WHERE w.owner_user_id=$1 AND b.id=$2
    ), page AS (
      SELECT f.page->>'id' AS id, f.xmin::text AS grant_version
      FROM facebook_spaces f JOIN owned b ON b.id=f.brand_id
      WHERE f.owner_id=$1 AND f.expires_at IS NULL AND f.page IS NOT NULL AND f.page->>'id' ~ '^[1-9][0-9]*$'
    )
    SELECT a.id,a.channel,a.provider,a.provider_account_ref AS account,a.provider_profile_ref AS profile,
      a.can_fetch_analytics AS allowed,s.profile_url AS url,extract(epoch FROM a.connected_at)::text AS since
    FROM social_provider_account_bindings a JOIN social_provider_profiles p USING(brand_id,provider,provider_profile_ref)
    JOIN social_publishing_accounts s ON s.id=a.publishing_account_id AND s.brand_id=a.brand_id AND s.channel=a.channel
    JOIN owned b ON b.id=a.brand_id
    WHERE p.status='active' AND a.binding_status='active' AND a.connection_status='connected'
      AND a.channel IN ('facebook','instagram','linkedin')
    UNION ALL
    SELECT 'page','facebook','meta-direct',id,'',true,'https://www.facebook.com/'||id,grant_version FROM page
    UNION ALL
    SELECT 'ig','instagram','meta-direct',g.account->>'id',g.page_id,true,
      CASE WHEN g.account->>'username' ~ '^[a-zA-Z0-9_.]+$' THEN 'https://www.instagram.com/'||(g.account->>'username')||'/' END,
      extract(epoch FROM g.connected_at)::text
    FROM ig_trial_connections g JOIN page ON page.id=g.page_id
    WHERE g.owner_id=$1 AND g.brand_id=$2 AND g.account->>'id' ~ '^[1-9][0-9]*$'
    ORDER BY channel,provider,id`, [owner,brand])).rows
}

// Only current destinations and the latest observation of each measured post.
// Do not pass the raw provider JSON, URLs, post text or private identifiers.
async function observedPosts(pool: Pool, owner: string, brand: string, a: Connection) {
  const result = a.provider === "meta-direct" ? await pool.query(`
    SELECT measured_at, metrics FROM (
      SELECT p.measured_at,p.result AS metrics FROM facebook_posts p JOIN facebook_spaces f ON f.space=p.space
      WHERE f.owner_id=$1 AND f.brand_id=$2 AND $3='facebook' AND p.page->>'id'=$4 AND f.page->>'id'=$4
        AND p.status='published' AND p.measured_at IS NOT NULL
      UNION ALL
      SELECT measured_at,results FROM direct_channel_jobs
      WHERE owner_id=$1 AND brand_id=$2 AND channel=$3 AND destination_id=$4 AND state='published' AND measured_at IS NOT NULL
    ) samples ORDER BY measured_at DESC LIMIT 12`,[owner,brand,a.channel,a.account]) :
    await pool.query(`
      SELECT observed_at AS measured_at, jsonb_build_object('likes',likes,'comments',comments,'shares',shares,'saves',saves,
        'reach',reach,'views',views,'impressions',impressions,'clicks',clicks) AS metrics
      FROM (
        SELECT DISTINCT ON (provider_publication_ref) * FROM social_post_analytics
        WHERE provider_binding_id=$1 ORDER BY provider_publication_ref,provider_updated_at DESC
      ) samples ORDER BY observed_at DESC LIMIT 12`,[a.id])
  return result.rows.flatMap(({ measured_at, metrics }) => {
    const counts = Object.fromEntries(Object.entries(metrics ?? {}).filter(([key,count]) =>
      ["likes","comments","shares","reach","views","saved","saves","reactions","impressions","clicks"].includes(key)
      && Number.isSafeInteger(count) && Number(count) >= 0))
    return Object.keys(counts).length ? [{ source:"UNDA", measuredAt: measured_at.toISOString(), counts }] : []
  })
}

// A newly linked Page may have no posts measured by UNDA yet. Resolve only
// the existing, current paid member grant. Never hold a lock across Graph I/O.
async function pageSnapshot(pool:Pool, owner:string, brand:string, account:Connection) {
  const pilot=await memberPilot(pool,owner,brand)
  if (!pilot?.connectedPage || pilot.pageId!==account.account || pilot.connectedPage.id!==account.account) return null
  const client=await pool.connect()
  let grant
  try {
    await client.query("BEGIN")
    const row=await client.query<{space:Buffer;page:FacebookPage}>(`
      SELECT space,page FROM facebook_spaces
      WHERE owner_id=$1 AND brand_id=$2 AND expires_at IS NULL AND page->>'id'=$3
        AND page->>'businessId'=$4 AND xmin::text=$5 FOR SHARE`,
      [owner,brand,account.account,pilot.graph.businessId,account.since])
    const entry=row.rowCount===1 && row.rows[0]
    if (entry) grant=await readPageGrant(client,entry.space,entry.page,createConnectionContextCipher(pilot.key))
    await client.query("COMMIT")
  } catch (e) { await client.query("ROLLBACK"); throw e } finally { client.release() }
  return grant ? createFacebook(pilot.graph).pageResearch(grant.token,grant.page) : null
}

async function instagramSnapshot(pool:Pool,owner:string,brand:string,connection:Connection) {
  const pilot=await memberPilot(pool,owner,brand)
  if (!pilot?.connectedPage || !pilot.instagram || pilot.instagram.id!==connection.account ||
    pilot.connectedPage.id!==connection.profile || pilot.pageId!==connection.profile || !connection.since) return null
  const client=await pool.connect()
  let grant
  try {
    await client.query("BEGIN")
    const pinned=await client.query(`
      SELECT 1 FROM facebook_spaces f JOIN brands b ON b.id=f.brand_id
      JOIN workspaces w ON w.id=b.workspace_id AND w.owner_user_id=f.owner_id
      JOIN auth_user u ON u.id=f.owner_id AND u."emailVerified"
      WHERE f.owner_id=$1 AND f.brand_id=$2 AND f.expires_at IS NULL
        AND f.page->>'id'=$3 AND f.page->>'businessId'=$4
        AND NOT EXISTS (SELECT 1 FROM brand_profiles p WHERE p.brand_id=f.brand_id AND p.archived)
      FOR SHARE OF f,b,w,u`,[owner,brand,pilot.pageId,pilot.graph.businessId])
    if (pinned.rowCount===1) grant=await readInstagramGrant(client,[owner,brand],pilot.pageId,
      createConnectionContextCipher(pilot.key),{id:pilot.instagram.id,username:pilot.instagram.username,since:connection.since})
    await client.query("COMMIT")
  } catch (e) { await client.query("ROLLBACK"); throw e } finally { client.release() }
  return grant ? instagramResearch(pilot.graph.version,grant.token,grant.account,pilot.graph.appSecret) : null
}

export async function accountEvidence(pool: Pool, owner: string, brand: string, a: Connection) {
  if (!a.allowed) return { metrics: null, measuredPosts: [] }
  const measuredPosts = await observedPosts(pool,owner,brand,a)
  if (a.provider==="meta-direct" && a.channel==="facebook") {
    const metrics=await pageSnapshot(pool,owner,brand,a).catch(()=>null)
    return { metrics,measuredPosts }
  }
  if (a.provider==="meta-direct" && a.channel==="instagram") {
    const metrics=await instagramSnapshot(pool,owner,brand,a).catch(()=>null)
    return { metrics,measuredPosts }
  }
  const apiKey = process.env.ZERNIO_ANALYTICS_KEY?.trim()
  if (a.provider === "zernio" && apiKey) {
    try {
      const client = createZernioClient({ ...readZernioEnvironment(),apiKey },{ timeoutMs:6500 })
      const observed = utcDate(Date.now()), from = shift(observed,-28), to = shift(observed,-1)
      const data = await brandReport(client,owner,brand,[a],from,to)
      const series = data.status === "ready" && data.series[0]
      if (!series) return { metrics:null, measuredPosts }
      const { posts, views, engagement } = windowData([series],from,to).total
      return { metrics: { source:"Zernio",from,to,posts,views,engagement,currentFollowers:series.currentFollowers ?? null,observed }, measuredPosts }
    } catch { /* Missing access, partial data or an upstream outage cannot establish zero. */ }
  }
  return { metrics:null, measuredPosts }
}
