import type { Pool } from "pg"
import { createIsoDateTime } from "../core/domain/primitives"
import { processNextProviderWebhook } from "../application/publishing/process-provider-webhooks"
import { PostgresSocialReconciliationStore } from "../infrastructure/postgres/social-reconciliation-store"
import { PostgresSocialWebhookStore } from "../infrastructure/postgres/social-webhook-store"
import { resolveZernioWebhook } from "../infrastructure/zernio/webhooks"
import { createZernioClient } from "../infrastructure/zernio/client"
import { refreshZernioBinding } from "./account-webhooks"
import type { ZernioEnvironment } from "../infrastructure/zernio/environment"

export async function runSocialWebhookTick(pool: Pool, environment: ZernioEnvironment, handleAnalytics: (profile: string | null) => Promise<void> = async () => {}) {
  if (!environment.publishingEnabled) return { status: "disabled" as const }
  const client = createZernioClient(environment)
  return processNextProviderWebhook({ inbox: new PostgresSocialWebhookStore(pool), reconciliations: new PostgresSocialReconciliationStore(pool),
    interpret: (provider, payload) => { if (provider !== "zernio") return { type: "ignored" }; return resolveZernioWebhook(payload, client) },
    now: () => createIsoDateTime(new Date().toISOString()), retryPolicy: { maxAttempts: environment.publishMaxAttempts },
    handleAccount: async (provider, providerAccountRef) => {
      if (provider !== "zernio") return
      await refreshZernioBinding(pool, client, providerAccountRef)
    },
    handleAnalytics: async (provider, profile) => { if (provider === "zernio") await handleAnalytics(profile) },
  })
}
