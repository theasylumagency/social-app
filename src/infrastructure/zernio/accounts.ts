import { ConnectionFlowError, type PageChoice } from "../../application/social-connections/connection-flow"
import type { ProviderBindingHealth, SocialConnectionChannel } from "../../application/social-connections/connection-store"
import type { createZernioClient } from "./client"

type Client = ReturnType<typeof createZernioClient>
type AccountScope = { profileRef: string; channel: SocialConnectionChannel }

export function accountObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ConnectionFlowError("providerRejected")
  return value as Record<string, unknown>
}

export function accountId(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,160}$/u.test(value)) throw new ConnectionFlowError("providerRejected")
  return value
}

export function isMissingAccount(response: { status: number; data: unknown }) {
  if (response.status !== 404) return false
  if (accountObject(accountObject(response.data).error).code !== "account_not_found") throw new ConnectionFlowError("unavailable")
  return true
}

/** Health and authorization are read server-side. Neither callback nor webhook claims grant permissions. */
export async function readZernioAccountHealth(client: Client, accountRef: string, expected: AccountScope): Promise<ProviderBindingHealth> {
  const response = await client.request({ method: "GET", path: `accounts/${accountId(accountRef)}/health`, acceptedStatuses: [404] })
  if (isMissingAccount(response)) return { connectionStatus: "disconnected", canPublish: false, canFetchAnalytics: false,
    capabilities: { publish: false, analytics: false } }
  const data = accountObject(response.data)
  if (data.id !== accountRef || data.platform !== expected.channel || data.profileId !== expected.profileRef) {
    throw new ConnectionFlowError("accountMismatch")
  }
  if (typeof data.canPost !== "boolean" || typeof data.canFetchAnalytics !== "boolean" || typeof data.tokenValid !== "boolean"
    || typeof data.needsReconnect !== "boolean" || typeof data.analyticsSupported !== "boolean"
    || (data.status !== "healthy" && data.status !== "warning" && data.status !== "error")) throw new ConnectionFlowError("providerRejected")
  const healthy = data.tokenValid && !data.needsReconnect && data.status !== "error"
  const canPublish = healthy && data.canPost
    && (data.publishingRestriction == null || accountObject(data.publishingRestriction).blocksPublishNow === false)
  const canFetchAnalytics = healthy && data.canFetchAnalytics && data.analyticsSupported
  return { connectionStatus: healthy ? "connected" : "disconnected", canPublish, canFetchAnalytics,
    capabilities: { publish: canPublish, analytics: canFetchAnalytics } }
}

export async function readConnectedAccount(client: Client, accountRef: string, expected: AccountScope) {
  const account = accountObject((await client.request({ method: "GET", path: `accounts/${accountId(accountRef)}` })).data)
  if (account.id !== accountRef || account.profileId !== expected.profileRef || account.platform !== expected.channel
    || account.isActive !== true || account.isEnabled !== true || account.status !== "connected"
    || account.needsReconnection !== false || account.platformStatus !== "active") throw new ConnectionFlowError("accountMismatch")
  return account
}

async function defaultDestination(client: Client, accountRef: string) {
  const cursors = new Set<string>()
  let cursor: string | undefined
  let destination: Record<string, unknown> | undefined
  // The default is not necessarily on page one. Never infer it from list order.
  for (let page = 0; page < 20; page++) {
    const response = await client.request({ method: "GET", path: `accounts/${accountId(accountRef)}/destinations`,
      query: { limit: "100", ...(cursor ? { cursor } : {}) } })
    const result = accountObject(response.data)
    if (!Array.isArray(result.data)) throw new ConnectionFlowError("providerRejected")
    for (const item of result.data.map(accountObject)) {
      if (item.isDefault !== true) continue
      if (destination) throw new ConnectionFlowError("accountMismatch")
      destination = item
    }
    const pagination = accountObject(result.pagination)
    if (pagination.hasMore === false) {
      if (!destination) throw new ConnectionFlowError("accountMismatch")
      return destination
    }
    if (pagination.hasMore !== true || typeof pagination.nextCursor !== "string" || !pagination.nextCursor
      || cursors.has(pagination.nextCursor)) throw new ConnectionFlowError("providerRejected")
    cursor = pagination.nextCursor
    cursors.add(cursor)
  }
  throw new ConnectionFlowError("providerRejected")
}

function linkedInId(value: unknown, kind: "organization" | "person") {
  if (typeof value !== "string") throw new ConnectionFlowError("accountMismatch")
  const prefix = `urn:li:${kind}:`
  return prefix + accountId(value.startsWith(prefix) ? value.slice(prefix.length) : value)
}

export function matchesChoice(choice: PageChoice, nativeRef: string) {
  if (choice.kind === "organization") return linkedInId(choice.id, "organization") === nativeRef
  if (choice.kind === "member") return nativeRef.startsWith("urn:li:person:")
  return choice.id === nativeRef
}

/** A LinkedIn member's destination id is always "personal". Use the account's native member id for identity. */
export async function readNativeDestination(client: Client, channel: SocialConnectionChannel, accountRef: string,
  platformUserId: unknown, choice?: PageChoice) {
  if (channel === "instagram") return accountId(platformUserId)
  const destination = await defaultDestination(client, accountRef)
  let nativeRef: string
  if (channel === "facebook" && destination.kind === "page") {
    nativeRef = accountId(destination.id)
  } else if (channel === "linkedin" && destination.kind === "organization") {
    nativeRef = linkedInId(destination.urn ?? destination.id, "organization")
    if (linkedInId(destination.id, "organization") !== nativeRef) throw new ConnectionFlowError("accountMismatch")
  } else if (channel === "linkedin" && destination.kind === "member" && destination.id === "personal") {
    nativeRef = linkedInId(platformUserId, "person")
    if (nativeRef === "urn:li:person:personal") throw new ConnectionFlowError("accountMismatch")
  } else throw new ConnectionFlowError("accountMismatch")
  if (choice && !matchesChoice(choice, nativeRef)) throw new ConnectionFlowError("accountMismatch")
  return nativeRef
}

/** Publishing to a member relies on the current default, so verify it again before dispatch. */
export async function verifyLinkedInMember(client: Client, profileRef: string, accountRef: string, nativeAccountRef: string) {
  const account = await readConnectedAccount(client, accountRef, { profileRef, channel: "linkedin" })
  if (!nativeAccountRef.startsWith("urn:li:person:")
    || await readNativeDestination(client, "linkedin", accountRef, account.platformUserId) !== nativeAccountRef) {
    throw new ConnectionFlowError("accountMismatch")
  }
}
