import type { Pool } from "pg"
import type { SocialConnectionChannel } from "../application/social-connections/connection-store"
import { createIsoDateTime } from "../core/domain/primitives"
import { processNextProviderWebhook } from "../application/publishing/process-provider-webhooks"
import { PostgresSocialReconciliationStore, PostgresSocialWebhookStore } from "../infrastructure/postgres"
import { resolveZernioWebhook } from "../infrastructure/zernio/webhooks"
import { createZernioClient } from "../infrastructure/zernio/client"
import { readZernioAccountHealth } from "../infrastructure/zernio/accounts"
import type { ZernioEnvironment } from "../infrastructure/zernio/environment"

export async function runSocialWebhookTick(pool: Pool, environment: ZernioEnvironment, handleAnalytics: (profile: string | null) => Promise<void> = async () => {}) {
  if (!environment.publishingEnabled) return { status: "disabled" as const }
  const client = createZernioClient(environment)
  return processNextProviderWebhook({ inbox: new PostgresSocialWebhookStore(pool), reconciliations: new PostgresSocialReconciliationStore(pool),
    interpret: (provider, payload) => { if (provider !== "zernio") return { type: "ignored" }; return resolveZernioWebhook(payload, client) },
    now: () => createIsoDateTime(new Date().toISOString()), retryPolicy: { maxAttempts: environment.publishMaxAttempts },
    handleAccount: async (provider, providerAccountRef) => {
      if (provider !== "zernio") return
      const binding = (await pool.query<{ id: string; channel: SocialConnectionChannel; profileRef: string; revision: string }>(
        `SELECT id,channel,provider_profile_ref AS "profileRef",updated_at::text AS revision FROM social_provider_account_bindings
          WHERE provider='zernio' AND provider_account_ref=$1 AND binding_status='active'`, [providerAccountRef])).rows[0]
      if (!binding) throw new Error("Provider account binding not found")
      const health = await readZernioAccountHealth(client, providerAccountRef, binding)
      // A disconnect or reconnect can commit while the health request is in flight. Retry stale reads.
      const result = await pool.query<{ id: string }>(`UPDATE social_provider_account_bindings SET connection_status=$2,can_publish=$3,
        can_fetch_analytics=$4,capabilities=$5::jsonb,health_checked_at=now(),updated_at=now(),
        connected_at=CASE WHEN $2='connected' AND connection_status<>'connected' THEN now() ELSE connected_at END,
        disconnected_at=CASE WHEN $2='disconnected' AND connection_status<>'disconnected' THEN now() ELSE disconnected_at END
        WHERE id=$6 AND updated_at=$7::timestamptz AND provider='zernio' AND provider_account_ref=$1 AND binding_status='active' RETURNING id`,
      [providerAccountRef, health.connectionStatus, health.canPublish, health.canFetchAnalytics, JSON.stringify(health.capabilities), binding.id, binding.revision])
      if (!result.rowCount) throw new Error("Provider account binding not found")
    },
    handleAnalytics: async (provider, profile) => { if (provider === "zernio") await handleAnalytics(profile) },
  })
}
