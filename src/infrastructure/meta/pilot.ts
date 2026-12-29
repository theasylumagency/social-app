import type { Pool } from "pg"
import type { MetaConfig } from "./graph"

export const metaOrigin = "https://app.unda.pro"
export const trialPath = "/api/meta/trial"
export const callbackPath = "/api/meta/callback"
export type Pilot = {
  ownerId: string; brandId: string; pageId: string; key: string; graph: MetaConfig
  /** Selectable owners bind their own Page explicitly. No ID means no destination yet. */
  selectable?: boolean
  brandName?: string
  connectedPage?: {id:string;name:string}
  instagram?: { id: string; username: string; businessVerified: boolean }
}
const brand = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9_.:-]{1,256}$/.test(value)
const numeric = (value: unknown): value is string => typeof value === "string" && /^[1-9]\d{0,31}$/.test(value)
const handle = (value: unknown): value is string => typeof value === "string" &&
  /^[a-zA-Z0-9_.]{1,30}$/.test(value) && !/(^\.|\.\.|\.$)/.test(value)

// Public IDs for the separate UNDA Business Page Discovery configuration.
// No user-supplied business or Page ID can change these bounds.
// The app secret and trial encryption key are provisioned only on the application host.
function primaryPilot(env: NodeJS.ProcessEnv): Pilot | null {
  const { META_TRIAL_OWNER_ID: ownerId, META_TRIAL_BRAND_ID: brandId, META_TRIAL_PAGE_ID: pageId,
    META_APP_SECRET: appSecret, META_TRIAL_KEY: key } = env
  if (env.META_TRIAL_ENABLED !== "true" || env.BILLING_MODE !== "flitt-sandbox"
    || (env.SOCIAL_PUBLISHING_ENABLED ?? "false") !== "false"
    || env.BETTER_AUTH_URL?.replace(/\/$/,"") !== metaOrigin
    || !ownerId || !brandId || !pageId || !appSecret || !key
    || !brand(ownerId) || !brand(brandId)
    || !numeric(pageId) || !/^[a-f0-9]{32}$/i.test(appSecret)
    || !/^[A-Za-z0-9+/]{43}=$/.test(key) || Buffer.from(key,"base64").toString("base64") !== key
    || key === env.SOCIAL_CONNECTION_CONTEXT_KEY) return null
  const pilot: Pilot = { ownerId, brandId, pageId, key, graph: {
    appId:"1717116366864383", configId:"1133523323058693", businessId:"4568349533377368", version:"v27.0",
    redirectUri: metaOrigin + callbackPath, appSecret,
  } }
  const { META_TRIAL_INSTAGRAM_ID: id, META_TRIAL_INSTAGRAM_USERNAME: username,
    META_TRIAL_INSTAGRAM_BUSINESS_VERIFIED: verified } = env
  if (id !== undefined || username !== undefined || verified !== undefined) {
    if (!numeric(id) || id === pageId || !handle(username) ||
      (verified !== undefined && verified !== "true" && verified !== "false")) return null
    pilot.instagram = { id, username, businessVerified: verified === "true" }
  }
  return pilot
}

// The optional list is atomic. A typo or ambiguous target must never route a
// request to UNDA or leave a partial allowlist available for review.
export function metaPilots(env: NodeJS.ProcessEnv = process.env): Pilot[] {
  const primary = primaryPilot(env)
  if (!primary?.graph.businessId) return []
  const raw = env.META_TRIAL_BRANDS
  if (raw === undefined) return [primary]
  let extra: unknown
  try { extra = JSON.parse(raw) } catch { return [] }
  if (!Array.isArray(extra) || extra.length > 2) return []

  const pilots = [primary]
  const brands = new Set([primary.brandId])
  const portfolios = new Set([primary.graph.businessId])
  const assets = new Set([primary.pageId])
  const names = new Set(["unda_pro"])
  if (primary.instagram) {
    assets.add(primary.instagram.id)
    names.add(primary.instagram.username.toLowerCase())
  }
  const keys = ["ownerId", "brandId", "businessId", "pageId", "instagramId", "username", "businessVerified"]
  for (const entry of extra) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
      Object.keys(entry).some(k => !keys.includes(k))) return []
    const { ownerId = primary.ownerId, brandId, businessId, pageId, instagramId, username, businessVerified = false } = entry
    if (!brand(ownerId) || (ownerId!==primary.ownerId && (env.UNDA_ACCESS_MODE!=="closed-beta" ||
        !(env.UNDA_BETA_MEMBER_IDS??"").split(",").includes(ownerId)))) return []
    if (!brand(brandId) || !numeric(businessId) || !numeric(pageId) || !numeric(instagramId) ||
      !handle(username) || typeof businessVerified !== "boolean" || brands.has(brandId) ||
      names.has(username.toLowerCase()) || assets.has(businessId) || pageId === instagramId) return []
    portfolios.add(businessId)
    if ([pageId, instagramId].some(id => assets.has(id) || portfolios.has(id))) return []
    brands.add(brandId)
    names.add(username.toLowerCase())
    assets.add(pageId)
    assets.add(instagramId)
    pilots.push({ ...primary, ownerId, brandId, pageId, graph: { ...primary.graph, businessId },
      instagram: { id: instagramId, username, businessVerified } })
  }
  return pilots
}

export function metaPilot(env: NodeJS.ProcessEnv = process.env): Pilot | null {
  return metaPilots(env)[0] ?? null
}

export function metaPilotForBrand(brandId: string, env: NodeJS.ProcessEnv = process.env): Pilot | null {
  return metaPilots(env).find(pilot => pilot.brandId === brandId) ?? null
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
