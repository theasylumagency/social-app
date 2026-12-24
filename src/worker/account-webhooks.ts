import type { Pool } from "pg"
import type { ClaimedProviderWebhookEvent } from "../application/publishing/webhook-store"
import type { SocialConnectionChannel } from "../application/social-connections/connection-store"
import { PostgresSocialWebhookStore } from "../infrastructure/postgres/social-webhook-store"
import { readZernioAccountHealth } from "../infrastructure/zernio/accounts"
import type { createZernioClient } from "../infrastructure/zernio/client"
import { interpretZernioWebhook } from "../infrastructure/zernio/webhooks"

type Client = ReturnType<typeof createZernioClient>
type Binding = { id: string; channel: SocialConnectionChannel; profileRef: string; revision: string }

/** The signed event only triggers a refresh. A late event cannot prescribe the state.
 * Refetch before opening a transaction, and reject races with a disconnect or a new binding. */
export async function refreshZernioBinding(pool: Pool, client: Client, account: string, event?: ClaimedProviderWebhookEvent) {
  const binding = (await pool.query<Binding>(
    `SELECT b.id,b.channel,b.provider_profile_ref AS "profileRef",b.updated_at::text AS revision
     FROM social_provider_account_bindings b JOIN social_provider_profiles p
       ON p.provider=b.provider AND p.provider_profile_ref=b.provider_profile_ref AND p.brand_id=b.brand_id
     WHERE b.provider='zernio' AND b.provider_account_ref=$1 AND b.binding_status='active' AND p.status='active'`,
    [account])).rows[0]
  // The webhook may arrive before the browser has finished saving the association.
  if (!binding) throw new Error("Account binding unavailable")
  const health = await readZernioAccountHealth(client, account, binding)
  const c = await pool.connect()
  try {
    await c.query("BEGIN")
    await c.query("SET LOCAL lock_timeout='3s'")
    // Lease ownership and the binding change must commit together. Roll back both on stale health.
    if (event) await new PostgresSocialWebhookStore(c).complete(event, "processed", true)
    const result = await c.query(`UPDATE social_provider_account_bindings b SET
      connection_status=$2,can_publish=$3,can_fetch_analytics=$4,capabilities=$5::jsonb,health_checked_at=now(),updated_at=now(),
      connected_at=CASE WHEN $2='connected' AND connection_status<>'connected' THEN now() ELSE connected_at END,
      disconnected_at=CASE WHEN $2='disconnected' AND connection_status<>'disconnected' THEN now() ELSE disconnected_at END
      WHERE b.id=$6 AND b.updated_at=$7::timestamptz AND b.provider='zernio' AND b.provider_account_ref=$1 AND b.binding_status='active'
      AND EXISTS (SELECT 1 FROM social_provider_profiles p WHERE p.provider=b.provider AND p.provider_profile_ref=b.provider_profile_ref
        AND p.brand_id=b.brand_id AND p.status='active')`,
    [account, health.connectionStatus, health.canPublish, health.canFetchAnalytics, JSON.stringify(health.capabilities), binding.id, binding.revision])
    if (result.rowCount !== 1) throw new Error("Account binding changed")
    await c.query("COMMIT")
  } catch (error) {
    await c.query("ROLLBACK")
    throw error
  } finally { c.release() }
}

/** Drain only accepted v2 Zernio account receipts. No queue, media, post or analytics calls. */
export async function runAccountWebhookTick(pool: Pool, client: Client) {
  const inbox = new PostgresSocialWebhookStore(pool)
  const receipt = await inbox.claimZernioAccount(new Date(), 30_000)
  if (!receipt) return "idle"
  try {
    if (receipt.payload.id !== receipt.eventId || receipt.payload.type !== receipt.eventType) throw new Error("Mismatched receipt")
    const event = interpretZernioWebhook(receipt.payload)
    if (event.type === "ignored") {
      await inbox.complete(receipt, "ignored", true)
      return "ignored"
    }
    if (event.type !== "account") throw new Error("Unexpected webhook type")
    await refreshZernioBinding(pool, client, event.providerAccountRef, receipt)
    return "processed"
  } catch {
    const delay = Math.min(300_000, 15_000 * 2 ** Math.min(5, receipt.processingAttempts - 1))
    const maxAttempts = 8
    await inbox.retry(receipt, new Date(Date.now() + delay), "accountRefreshFailed", maxAttempts)
    return receipt.processingAttempts >= maxAttempts ? "failed" : "retry"
  }
}
