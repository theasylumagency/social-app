import type { Pool } from "pg"
import type { MetaConfig } from "./graph"

export const metaOrigin = "https://app.unda.pro"
export const trialPath = "/api/meta/trial"
export const callbackPath = "/api/meta/callback"
export type Pilot = { ownerId: string; brandId: string; pageId: string; key: string; graph: MetaConfig }

// Public IDs for the separate UNDA Business Page Discovery configuration.
// No user-supplied business or Page ID can change these bounds.
// The app secret and trial encryption key are provisioned only on the application host.
export function metaPilot(env: NodeJS.ProcessEnv = process.env): Pilot | null {
  const { META_TRIAL_OWNER_ID: ownerId, META_TRIAL_BRAND_ID: brandId, META_TRIAL_PAGE_ID: pageId,
    META_APP_SECRET: appSecret, META_TRIAL_KEY: key } = env
  if (env.META_TRIAL_ENABLED !== "true" || env.BILLING_MODE !== "flitt-sandbox"
    || (env.SOCIAL_PUBLISHING_ENABLED ?? "false") !== "false"
    || env.BETTER_AUTH_URL?.replace(/\/$/,"") !== metaOrigin
    || !ownerId || !brandId || !pageId || !appSecret || !key
    || ![ownerId, brandId].every(x=>/^[a-zA-Z0-9_.:-]{1,256}$/.test(x))
    || !/^[1-9]\d{0,31}$/.test(pageId) || !/^[a-f0-9]{32}$/i.test(appSecret)
    || !/^[A-Za-z0-9+/]{43}=$/.test(key) || Buffer.from(key,"base64").toString("base64") !== key
    || key === env.SOCIAL_CONNECTION_CONTEXT_KEY) return null
  return { ownerId, brandId, pageId, key, graph: {
    appId:"1717116366864383", configId:"1133523323058693", businessId:"4568349533377368", version:"v27.0",
    redirectUri: metaOrigin + callbackPath, appSecret,
  } }
}

// Never select by name. The proof must match the one currently connected Page.
export async function matchesCurrentPage(pool: Pool, pilot: Pilot) {
  const result = await pool.query(`SELECT 1 FROM social_publishing_accounts a
    JOIN brands b ON b.id=a.brand_id JOIN workspaces w ON w.id=b.workspace_id
    JOIN social_provider_account_bindings p ON p.publishing_account_id=a.id AND p.brand_id=b.id
    JOIN social_provider_profiles f ON f.provider=p.provider AND f.provider_profile_ref=p.provider_profile_ref AND f.brand_id=b.id
    WHERE w.owner_user_id=$1 AND b.id=$2 AND a.native_account_ref=$3 AND a.channel='facebook'
    AND p.provider='zernio' AND p.connection_status='connected' AND p.binding_status='active' AND f.status='active'
    AND NOT EXISTS (SELECT 1 FROM brand_profiles bp WHERE bp.brand_id=b.id AND bp.archived)`,
  [pilot.ownerId,pilot.brandId,pilot.pageId])
  return result.rowCount === 1
}
