import { createHash } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import { ConnectionFlowError, type PageChoice, type SocialConnectionProvider, type VerifiedConnection } from "../../application/social-connections/connection-flow"
import type { SocialConnectionChannel } from "../../application/social-connections/connection-store"
import { accountId as ref, accountObject as record, isMissingAccount, matchesChoice, readConnectedAccount, readNativeDestination, readZernioAccountHealth } from "./accounts"
import { ZernioClientError, type createZernioClient } from "./client"

function text(value: unknown, max = 8000): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new ConnectionFlowError("providerRejected")
  return value
}

function checkedConnection(data: Record<string, unknown>, channel: SocialConnectionChannel, profileRef: string, id?: string) {
  if (data.platform !== channel || data.profileId !== profileRef || (id !== undefined && data.id !== id)) {
    throw new ConnectionFlowError("accountMismatch")
  }
  if (data.status === "expired") throw new ConnectionFlowError("expired")
  if (data.error != null && !(data.status === "awaiting_selection" && record(data.error).code === "options_truncated")) {
    throw new ConnectionFlowError("providerRejected")
  }
  return ref(data.id)
}

function choices(channel: SocialConnectionChannel, data: unknown): PageChoice[] {
  if (!Array.isArray(data) || data.length > 1000) throw new ConnectionFlowError("providerRejected")
  const pages = data.map((item): PageChoice => {
    const { id, name, kind } = record(item)
    if (channel === "facebook" && kind === "page") return { id: ref(id), name: text(name, 300) }
    if (channel === "linkedin" && (kind === "member" || kind === "organization")) {
      // LinkedIn can use URNs. These ids only go in the body, never into an endpoint path.
      const optionId = text(id, 160)
      if (!/^[A-Za-z0-9_:-]+$/u.test(optionId)) throw new ConnectionFlowError("providerRejected")
      return { id: optionId, name: text(name, 300), kind }
    }
    throw new ConnectionFlowError("providerRejected")
  })
  if (new Set(pages.map((page) => page.id)).size !== pages.length) throw new ConnectionFlowError("providerRejected")
  return pages
}

function loginUrl(channel: SocialConnectionChannel, value: unknown) {
  let url: URL
  try { url = new URL(text(value)) } catch { throw new ConnectionFlowError("providerRejected") }
  const hosts = [`${channel}.com`, `www.${channel}.com`, "zernio.com", "api.zernio.com"]
  if (channel === "facebook") hosts.push("m.facebook.com")
  if (url.protocol !== "https:" || url.username || url.password || url.port || !hosts.includes(url.hostname)) {
    throw new ConnectionFlowError("providerRejected")
  }
  return url.href
}

export function createZernioConnectionProvider(client: ReturnType<typeof createZernioClient>, applicationOrigin: string): SocialConnectionProvider {
  const request = async (input: Parameters<typeof client.request>[0]) => record((await client.request(input)).data)
  const verify = async (channel: SocialConnectionChannel, profileRef: string, connection: Record<string, unknown>,
    choice?: PageChoice): Promise<VerifiedConnection> => {
    if (connection.status !== "connected" || !Array.isArray(connection.accountIds) || connection.accountIds.length !== 1) {
      throw new ConnectionFlowError("providerRejected")
    }
    const providerAccountRef = ref(connection.accountIds[0])
    const expected = { channel, profileRef }
    const account = await readConnectedAccount(client, providerAccountRef, expected)
    const health = await readZernioAccountHealth(client, providerAccountRef, expected)
    if (health.connectionStatus !== "connected") throw new ConnectionFlowError("providerRejected")
    const nativeAccountRef = await readNativeDestination(client, channel, providerAccountRef, account.platformUserId, choice)
    let profileUrl: string | null = null
    if (typeof account.profileUrl === "string") {
      try {
        const url = new URL(account.profileUrl)
        if (url.protocol === "https:" && !url.username && !url.password && !url.port
          && (url.hostname === `${channel}.com` || url.hostname.endsWith(`.${channel}.com`))) profileUrl = url.origin + url.pathname
      } catch { /* Optional display metadata. */ }
    }
    return { ...health, channel, providerAccountRef, nativeAccountRef, profileUrl,
      username: typeof account.username === "string" ? account.username.slice(0, 200) : null,
      displayName: channel === "linkedin" && choice ? choice.name.slice(0, 200)
        : typeof account.displayName === "string" ? account.displayName.slice(0, 200) : null }
  }
  return {
    async ensureProfile(brandId) {
      const identity = createHash("sha256").update(brandId).digest("hex")
      const name = `UNDA ${identity}`
      const externalId = `unda-${identity}`
      const lookup = async () => {
        // Names are exact and unique per workspace. This also recovers v1 profiles without an external id.
        const result = await request({ method: "GET", path: "profiles", query: { name, includeOverLimit: "true" } })
        if (!Array.isArray(result.data) || result.data.length > 1 || record(result.pagination).hasMore !== false) throw new ConnectionFlowError("providerRejected")
        if (!result.data.length) return null
        const profile = record(result.data[0])
        if (profile.name !== name || (profile.externalId != null && profile.externalId !== externalId)) throw new ConnectionFlowError("accountMismatch")
        return ref(profile.id)
      }
      const existing = await lookup()
      if (existing) return existing
      try {
        const profile = await request({ method: "POST", path: "profiles", idempotencyKey: `unda-profile-${identity}`, body: { name, externalId } })
        if (profile.name !== name || profile.externalId !== externalId) throw new ConnectionFlowError("accountMismatch")
        return ref(profile.id)
      } catch (error) {
        if (error instanceof ZernioClientError && error.status === 409) { const found = await lookup(); if (found) return found }
        throw error
      }
    },
    async connectUrl(channel, profileRef, callbackUrl, reconnectAccountRef) {
      if (new URL(callbackUrl).origin !== new URL(applicationOrigin).origin) throw new ConnectionFlowError("invalidFlow")
      const connection = await request({ method: "POST", path: "connections", body: {
        platform: channel, profileId: ref(profileRef), redirectUrl: callbackUrl, hostedSelection: false, welcome: false,
        scopes: ["posting", "analytics"], ...(reconnectAccountRef ? { reconnectAccountId: ref(reconnectAccountRef) } : {}),
        ...(channel === "instagram" ? { loginMethod: "instagram_login" } : {}),
      } })
      const context = checkedConnection(connection, channel, profileRef)
      if (connection.status === "connected") return { type: "connected", account: await verify(channel, profileRef, connection) }
      if (connection.status !== "awaiting_authorization") throw new ConnectionFlowError("providerRejected")
      return { type: "redirect", authUrl: loginUrl(channel, connection.authUrl), context }
    },
    async callback(channel, profileRef, context, query) {
      if (query.has("error")) throw new ConnectionFlowError("providerRejected")
      if (query.get("connectionId") !== context || (query.has("profileId") && query.get("profileId") !== profileRef)
        || (query.has("platform") && query.get("platform") !== channel)) throw new ConnectionFlowError("accountMismatch")
      // The redirect is only a signal to refetch. Use the id saved before OAuth, never a browser-supplied account.
      const connection = await request({ method: "GET", path: `connections/${ref(context)}` })
      checkedConnection(connection, channel, profileRef, context)
      if (connection.status === "awaiting_selection" && channel !== "instagram") {
        return { type: "selection", pages: choices(channel, connection.options) }
      }
      const account = await verify(channel, profileRef, connection)
      if (query.has("accountId") && query.get("accountId") !== account.providerAccountRef) throw new ConnectionFlowError("accountMismatch")
      return { type: "connected", account }
    },
    async selectPage(channel, profileRef, context, choice, expectedNativeRef) {
      if (channel === "instagram" || (channel === "linkedin") !== !!choice.kind
        || (expectedNativeRef && !matchesChoice(choice, expectedNativeRef))) throw new ConnectionFlowError("accountMismatch")
      const connection = await request({ method: "POST", path: `connections/${ref(context)}/complete`, body: { optionIds: [choice.id] } })
      checkedConnection(connection, channel, profileRef, context)
      return verify(channel, profileRef, connection, choice)
    },
    async disconnect(profileRef, providerAccountRef) {
      const path = `accounts/${ref(providerAccountRef)}`
      const current = await client.request({ method: "GET", path, acceptedStatuses: [404] })
      if (isMissingAccount(current)) return { outcome: "alreadyDisconnected" }
      const account = record(current.data)
      if (account.id !== providerAccountRef || account.profileId !== profileRef) throw new ConnectionFlowError("accountMismatch")
      // Reuse the key for retries of this version of the account, never after a reconnect.
      const identity = createHash("sha256").update(JSON.stringify([profileRef, providerAccountRef, text(account.updatedAt)])).digest("hex")
      const response = await client.request({ method: "DELETE", path, idempotencyKey: `unda-disconnect-${identity}`, acceptedStatuses: [404] })
      if (isMissingAccount(response)) return { outcome: "alreadyDisconnected" }
      if (response.status !== 202) throw new ConnectionFlowError("providerRejected")
      let job = record(response.data)
      const jobId = ref(job.id)
      // A queued job is not proof of disconnection. A later retry or account webhook can resolve a timeout.
      for (const wait of [0, 200, 500, 1000, 2000, 3000, null]) {
        if (job.id !== jobId || job.type !== "account_disconnect") throw new ConnectionFlowError("accountMismatch")
        if (job.status === "succeeded") {
          const result = record(job.result)
          if (result.disconnected !== true || result.accountId !== providerAccountRef) throw new ConnectionFlowError("accountMismatch")
          return { outcome: "disconnected" }
        }
        if (job.status !== "queued" && job.status !== "running") throw new ConnectionFlowError("providerRejected")
        if (wait === null) break
        if (wait) await delay(wait)
        job = await request({ method: "GET", path: `jobs/${jobId}` })
      }
      throw new ConnectionFlowError("unavailable")
    },
  }
}
