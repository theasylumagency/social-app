import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import type { TestContext } from "node:test"
import { Pool } from "pg"
import { SocialConnectionService } from "../src/application/social-connections/service"
import { SocialProviderRegistry } from "../src/application/social-connections/provider-registry"
import { PostgresSocialConnectionFlowStore } from "../src/infrastructure/postgres/social-connection-flow-store"
import { PostgresSocialConnectionsStore } from "../src/infrastructure/postgres/social-connections-store"
import { ensurePersonalWorkspace } from "../src/infrastructure/postgres/workspace-store"
import { createZernioClient } from "../src/infrastructure/zernio/client"
import { createZernioConnectionProvider } from "../src/infrastructure/zernio/connect"
import { createConnectionContextCipher } from "../src/infrastructure/zernio/connection-context"
import { readZernioEnvironment } from "../src/infrastructure/zernio/environment"

export const origin = "http://localhost:3000"
export const secrets = ["temporary-facebook-secret", "connect-token-secret", "page-access-secret", "private@example.test"]
type Channel = "facebook" | "instagram" | "linkedin"

/** In-process v2 transport. All ids and permissions are synthetic. */
export function fakeZernio() {
  const calls: { url: URL; method: string; headers: Headers; body: Record<string, unknown> | undefined }[] = []
  const profiles = new Map<string, string>()
  const connections = new Map<string, { profileId: string; platform: Channel }>()
  const state = {
    callback: "", connectionId: "", pageId: "page-2", linkedInId: "123", direct: false,
    pages: [{ id: "page-1", kind: "page", name: "First Page", metadata: { private: secrets[2] } },
      { id: "page-2", kind: "page", name: "Chosen Page", metadata: { private: secrets[2] } }],
    linkedin: [{ id: "personal", kind: "member", name: "Team Member" },
      { id: "urn:li:organization:123", kind: "organization", name: "UNDA" }],
    failPath: "", failStatus: 503, disconnectStatus: 202, transform: (_url: URL, data: Record<string, unknown>): Record<string, unknown> => data,
  }
  const pagination = { nextCursor: null, hasMore: false }
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    const method = init?.method ?? "GET"
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined
    calls.push({ url, method, headers: new Headers(init?.headers), body })
    if (state.failPath === url.pathname) return Response.json({ error: { code: state.failStatus === 402 ? "payment_required" : "platform_api_error", message: secrets[0] } }, { status: state.failStatus })
    let data: Record<string, unknown>
    let status = 200
    const path = url.pathname.replace(/^\/v2\//u, "")
    const [, id, part] = path.split("/")
    if (path === "profiles" && method === "GET") {
      const name = url.searchParams.get("name")!
      data = { data: profiles.has(name) ? [{ id: profiles.get(name), name, externalId: null }] : [], pagination }
    } else if (path === "profiles" && method === "POST") {
      const name = String(body!.name)
      const id = `profile-${profiles.size + 1}`
      profiles.set(name, id)
      data = { id, name, externalId: body!.externalId }
      status = 201
    } else if (path === "connections" && method === "POST") {
      const platform = body!.platform as Channel
      const id = `connection-${connections.size + 1}`
      state.connectionId = id
      state.callback = String(body!.redirectUrl)
      const info = { platform, profileId: String(body!.profileId) }
      connections.set(id, info)
      data = state.direct ? { id, ...info, status: "connected", accountIds: [`account-${platform}`] } :
        { id, ...info, status: "awaiting_authorization", accountIds: [], authUrl: `https://www.${platform}.com/oauth` }
      status = 201
    } else if (path.startsWith("connections/") && id && connections.has(id)) {
      const info = connections.get(id)!
      if (part === "complete" && method === "POST") {
        if (body!.completionToken !== "proof-" + id) return Response.json({ error: { code: "invalid_field_value" } }, { status: 400 })
        const selected = (body!.optionIds as string[])[0]!
        if (info.platform === "linkedin") state.linkedInId = selected.replace("urn:li:organization:", "")
        else state.pageId = selected
        data = { id, ...info, status: "connected", accountIds: [`account-${info.platform}`], error: null }
      } else if (!part && method === "GET") {
        data = info.platform === "instagram" ? { id, ...info, status: "connected", accountIds: ["account-instagram"] } : {
          id, ...info, status: "awaiting_selection", accountIds: [], userProfile: { displayName: secrets[3] },
          options: info.platform === "linkedin" ? state.linkedin : state.pages,
        }
      } else throw Error("Unexpected mock operation")
    } else if (path.startsWith("accounts/account-") && id) {
      const platform = id.slice("account-".length)
      const identity = { id, profileId: "profile-1", platform }
      if (part === "health") {
        data = { ...identity, status: "healthy", tokenValid: true, needsReconnect: false, canPost: true, canFetchAnalytics: true,
          analyticsSupported: true, publishingRestriction: null }
      } else if (part === "destinations") {
        const rows = platform === "facebook" ? state.pages.map((page) => ({ ...page, isDefault: page.id === state.pageId })) : [
          { kind: "member", id: "personal", isDefault: state.linkedInId === "personal" },
          { kind: "organization", id: "123", urn: "urn:li:organization:123", isDefault: state.linkedInId === "123" },
        ]
        data = { data: rows, pagination }
      } else if (method === "DELETE") {
        if (state.disconnectStatus === 404) return Response.json({ error: { code: "account_not_found" } }, { status: 404 })
        data = { id: `disconnect-${platform}`, status: "queued", result: null, type: "account_disconnect" }
        status = state.disconnectStatus
      } else if (!part && method === "GET") {
        data = { ...identity, isEnabled: true, status: "connected", platformStatus: "active", isActive: true, needsReconnection: false,
          platformUserId: platform === "instagram" ? "ig-123" : platform === "facebook" ? state.pageId : state.linkedInId === "personal" ? "user-123" : state.linkedInId,
          displayName: "Connected account", username: "test-brand", profileUrl: `https://www.${platform}.com/brand?example=${secrets[0]}`,
          updatedAt: "2026-12-22T06:13:00Z", metadata: { private: secrets[2] } }
      } else throw Error("Unexpected mock account operation")
    } else if (path.startsWith("jobs/disconnect-") && id && method === "GET") {
      data = { id, type: "account_disconnect", status: "succeeded", result: { disconnected: true, accountId: id.replace("disconnect-", "account-") } }
    } else throw new Error(`Unexpected fixture endpoint: ${method} ${path}`)
    return Response.json(state.transform(url, data), { status })
  }
  const client = createZernioClient(readZernioEnvironment({ NODE_ENV: "test", BETTER_AUTH_URL: origin, ZERNIO_API_KEY: "fixture-api-key" }), { fetch: fetcher })
  const query = () => {
    const params = new URL(state.callback).searchParams
    params.set("connectionId", state.connectionId)
    params.set("connection_status", connections.get(state.connectionId)!.platform === "instagram" ? "connected" : "awaiting_selection")
    if (params.get("connection_status") === "awaiting_selection") params.set("completionToken", "proof-" + state.connectionId)
    return params
  }
  return { calls, profiles, state, client, fetcher, query, provider: createZernioConnectionProvider(client, origin) }
}

export async function connectionFixture(t: TestContext) {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL is required; connection integration coverage must not be skipped")
  const admin = new Pool({ connectionString: process.env.DATABASE_URL })
  const schema = `connection_test_${randomUUID().replaceAll("-", "")}`
  assert.match(schema, /^connection_test_[a-f0-9]{32}$/u)
  await admin.query(`CREATE SCHEMA "${schema}"`)
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, options: `-c search_path=${schema}` })
  t.after(async () => { await pool.end(); await admin.query(`DROP SCHEMA "${schema}" CASCADE`); await admin.end() })
  for (const file of (await readdir(new URL("../db/migrations/", import.meta.url))).filter((f) => f.endsWith(".sql")).sort()) {
    await pool.query(await readFile(new URL(`../db/migrations/${file}`, import.meta.url), "utf8"))
  }
  for (const id of ["owner", "other"]) {
    await pool.query('INSERT INTO auth_user(id,name,email,"emailVerified") VALUES($1,$1,$2,true)', [id, `${id}@example.test`])
    const workspace = await ensurePersonalWorkspace(pool, id)
    await pool.query("INSERT INTO brands(id,created_at,workspace_id) VALUES($1,now(),$2)", [`brand-${id}`, workspace.workspaceId])
  }
  const fake = fakeZernio()
  const cipher = createConnectionContextCipher(randomBytes(32).toString("base64"))
  const accounts = new PostgresSocialConnectionsStore(pool)
  const forSession = (sessionId: string) => new SocialConnectionService(new PostgresSocialConnectionFlowStore(pool), new SocialProviderRegistry([["zernio", fake.provider]]), cipher, origin, sessionId)
  const service = forSession("browser-1")
  const scope = { ownerId: "owner", brandId: "brand-owner" }
  const begin = async (channel: Channel = "facebook", accountId?: string) => {
    await service.begin(scope.ownerId, scope.brandId, channel, accountId)
    const query = fake.query()
    return { query, id: query.get("flow")!.split(".")[0]! }
  }
  const row = async (id: string) => (await pool.query("SELECT * FROM social_connection_intents WHERE id=$1", [id])).rows[0]!
  return { pool, fake, cipher, accounts, service, forSession, scope, begin, row }
}
