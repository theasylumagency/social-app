import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto"
import type { SocialPublishingAccountId } from "../../blueprints/social/content-publish-eligibility"
import {
  ConnectionFlowError, type ConnectionContextCipher, type ConnectionFlowSession, type ConnectionIntent,
  type SocialConnectionFlowStore, type SocialConnectionProvider, type VerifiedConnection
} from "./connection-flow"
import type { SocialConnectionChannel } from "./connection-store"
import type { SocialProviderRegistry } from "./provider-registry"

export const isConnectionIntentId = (value: string) => /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu.test(value)
const digest = (value: string) => createHash("sha256").update(value).digest()
type ContextEnvelope = {
  targetAccountId: string | null
  providerContext: string
  sessionId: string
  completionToken?: string
}

export class SocialConnectionService {
  constructor(private readonly store: SocialConnectionFlowStore,
    private readonly providers: SocialProviderRegistry<SocialConnectionProvider>,
    private readonly cipher: ConnectionContextCipher, private readonly origin: string,
    private readonly sessionId: string,
    private readonly allowChannel: (channel: SocialConnectionChannel) => boolean = () => true) {
    if (!sessionId) throw new ConnectionFlowError("invalidFlow")
  }

  async begin(ownerId: string, brandId: string, channel: SocialConnectionChannel, targetAccountId: string | null = null) {
    if (!["facebook", "instagram", "linkedin"].includes(channel) || !brandId || brandId.length > 160
      || (targetAccountId !== null && (!targetAccountId || targetAccountId.length > 160))) throw new ConnectionFlowError("invalidFlow")
    if (!this.allowChannel(channel)) throw new ConnectionFlowError("invalidFlow")
    const prepared = await this.store.transaction(ownerId, { brandId }, async (session) => {
      const target = targetAccountId ? await session.accounts.resolveAccount(session.scope, targetAccountId as SocialPublishingAccountId) : null
      if (targetAccountId && (!target || target.binding.channel !== channel || target.binding.provider !== "zernio")) {
        throw new ConnectionFlowError("accountMismatch")
      }
      const provider = this.providers.resolve("zernio")
      let profile = await session.profile("zernio")
      if (!profile) profile = await session.accounts.saveProfile(session.scope, {
        id: `profile:${randomUUID()}`, provider: "zernio",
        providerProfileRef: await provider.ensureProfile(brandId)
      })
      if (profile.status !== "active") throw new ConnectionFlowError("unavailable")
      if (target && target.binding.providerProfileRef !== profile.providerProfileRef) throw new ConnectionFlowError("accountMismatch")
      const id = randomUUID()
      const flow = `${id}.${randomBytes(32).toString("base64url")}`
      await session.createIntent({
        id, provider: "zernio", profileRef: profile.providerProfileRef, channel, digest: digest(flow),
        expiresAt: new Date(Date.now() + 10 * 60_000), context: null
      })
      const callback = new URL("/api/social/connections/callback", this.origin)
      callback.searchParams.set("flow", flow)
      return { id, provider, profileRef: profile.providerProfileRef, callback: callback.href, reconnectAccountRef: target?.binding.providerAccountRef }
    })
    // Persist the intent before the remote call: failed attempts still count
    // toward the limit and uncertain responses can be safely abandoned.
    try {
      const result = await prepared.provider.connectUrl(channel, prepared.profileRef, prepared.callback, prepared.reconnectAccountRef)
      return await this.store.transaction(ownerId, { intentId: prepared.id }, async (session) => {
        this.live(session.intent, "initiated")
        await this.activeProfile(session, session.intent)
        if (result.type === "connected") {
          await this.bind(session, result.account, targetAccountId)
          return { connected: true as const }
        }
        // Bind the provider's connection to this intent before sending the browser to OAuth.
        const context: ContextEnvelope = { targetAccountId, providerContext: result.context, sessionId: this.sessionId }
        await session.setContext(this.cipher.seal(JSON.stringify(context), prepared.id))
        return { authUrl: result.authUrl }
      })
    } catch (error) { await this.fail(ownerId, prepared.id); throw error }
  }

  /**
   * Disconnects only the live provider binding. Canonical UNDA accounts and all
   * historic binding rows remain intact so old posts and analytics stay readable.
   */
  async disconnect(ownerId: string, brandId: string, accountId: string) {
    if (!brandId || brandId.length > 160 || !accountId || accountId.length > 160) throw new ConnectionFlowError("invalidFlow")
    let diagnostic: { provider: string | null; channel: string | null; accountId: string; stage: string } = {
      provider: null, channel: null, accountId, stage: "resolve-binding"
    }
    try {
      return await this.store.transaction(ownerId, { brandId }, async (session) => {
        const resolved = await session.accounts.resolveAccount(session.scope, accountId as SocialPublishingAccountId)
        if (!resolved) throw new ConnectionFlowError("accountMismatch")
        const { binding } = resolved
        diagnostic = { provider: binding.provider, channel: binding.channel, accountId, stage: "provider-disconnect" }
        if (binding.connectionStatus === "disconnected") return { brandId: session.scope.brandId, outcome: "alreadyDisconnected" as const }
        await this.providers.resolve(binding.provider).disconnect(binding.providerProfileRef, binding.providerAccountRef)
        diagnostic = { ...diagnostic, stage: "persist-disconnect" }
        await session.accounts.disconnectBinding(session.scope, binding.id)
        return { brandId: session.scope.brandId, outcome: "disconnected" as const }
      })
    } catch (error) {
      console.error("[social-disconnect] failed", {
        operation: "disconnect", ...diagnostic,
        code: error instanceof ConnectionFlowError ? error.code : "providerOrStoreFailure",
        status: error instanceof Error && "status" in error && typeof error.status === "number" ? error.status : null,
      })
      throw error
    }
  }

  private live(intent: ConnectionIntent | null, step: ConnectionIntent["step"]): asserts intent is ConnectionIntent {
    if (!intent || !this.allowChannel(intent.channel)) throw new ConnectionFlowError("invalidFlow")
    if (intent.expiresAt.getTime() <= Date.now()) throw new ConnectionFlowError("expired")
    if (intent.consumedAt || intent.step !== step) throw new ConnectionFlowError("invalidFlow")
  }

  private async activeProfile(session: ConnectionFlowSession, intent: ConnectionIntent) {
    const profile = await session.profile(intent.provider)
    if (!profile || profile.status !== "active" || profile.providerProfileRef !== intent.profileRef) {
      throw new ConnectionFlowError("unavailable")
    }
  }

  // In addition to checking workspace ownership, require the same authenticated browser session
  // for the callback, option list and confirmation. A different session must not consume the flow.
  private envelope(intent: ConnectionIntent): ContextEnvelope {
    if (!intent.context) throw new ConnectionFlowError("invalidFlow")
    try {
      const value = JSON.parse(this.cipher.open(intent.context, intent.id)) as ContextEnvelope
      if (!value || value.sessionId !== this.sessionId || !(value.targetAccountId === null || typeof value.targetAccountId === "string")
        || typeof value.providerContext !== "string" || !value.providerContext) throw Error()
      return value
    } catch { throw new ConnectionFlowError("invalidFlow") }
  }

  private selection(intent: ConnectionIntent) {
    const value = this.envelope(intent)
    if (!value.completionToken) throw new ConnectionFlowError("invalidFlow")
    return { ...value, completionToken: value.completionToken }
  }

  private async bind(session: ConnectionFlowSession, verified: VerifiedConnection, targetAccountId: string | null) {
    const intent = session.intent!
    if (intent.expiresAt.getTime() <= Date.now()) throw new ConnectionFlowError("expired")
    if (verified.channel !== intent.channel) throw new ConnectionFlowError("accountMismatch")
    const accounts = await session.accounts.listAccounts(session.scope)
    let match = accounts.find((a) => a.channel === verified.channel && verified.nativeAccountRef !== null && a.nativeAccountRef === verified.nativeAccountRef)
    // The provider reference is a secondary reconnect lookup, never canonical identity.
    for (const account of accounts.filter((a) => a.channel === verified.channel)) {
      const bindings = await session.accounts.listBindings(session.scope, account.id)
      if (bindings.some((b) => b.provider === intent.provider && b.providerAccountRef === verified.providerAccountRef)) {
        if (match && match.id !== account.id) throw new ConnectionFlowError("accountMismatch")
        match = account
      }
    }
    if (targetAccountId && match?.id !== targetAccountId) throw new ConnectionFlowError("accountMismatch")
    if (match?.nativeAccountRef && verified.nativeAccountRef && match.nativeAccountRef !== verified.nativeAccountRef) throw new ConnectionFlowError("accountMismatch")
    const id = match?.id ?? `social-account:${randomUUID()}` as SocialPublishingAccountId
    const saved = await session.accounts.saveAccount(session.scope, {
      id, channel: verified.channel,
      nativeAccountRef: verified.nativeAccountRef ?? match?.nativeAccountRef ?? null, username: verified.username,
      displayName: verified.displayName, profileUrl: verified.profileUrl
    })
    const bindings = await session.accounts.listBindings(session.scope, id)
    const active = bindings.find((b) => b.bindingStatus === "active")
    if (active?.provider === intent.provider && active.providerAccountRef === verified.providerAccountRef) {
      if (active.providerProfileRef !== intent.profileRef) throw new ConnectionFlowError("accountMismatch")
      await session.accounts.updateBindingHealth(session.scope, active.id, verified)
    } else {
      await session.accounts.activateBinding(session.scope, {
        ...verified, id: `social-binding:${randomUUID()}`, publishingAccountId: id,
        provider: intent.provider, providerProfileRef: intent.profileRef, expectedActiveBindingId: active?.id ?? null,
        verifiedNativeAccountRef: verified.nativeAccountRef
      })
    }
    await session.consume("completed")
    return { type: "connected" as const, brandId: saved.brandId }
  }

  async callback(ownerId: string, query: URLSearchParams) {
    const flow = query.get("flow") ?? ""
    const id = flow.split(".")[0] ?? ""
    if (!isConnectionIntentId(id) || !/^[a-f0-9-]{36}\.[A-Za-z0-9_-]{43}$/iu.test(flow)) throw new ConnectionFlowError("invalidFlow")
    let verifiedState = false
    try {
      return await this.store.transaction(ownerId, { intentId: id }, async (session) => {
        this.live(session.intent, "initiated")
        if (!timingSafeEqual(session.intent.digest, digest(flow))) throw new ConnectionFlowError("invalidFlow")
        const context = this.envelope(session.intent)
        verifiedState = true
        await this.activeProfile(session, session.intent)
        const result = await this.providers.resolve(session.intent.provider).callback(session.intent.channel, session.intent.profileRef, context.providerContext, query)
        if (session.intent.expiresAt.getTime() <= Date.now()) throw new ConnectionFlowError("expired")
        if (result.type === "connected") return this.bind(session, result.account, context.targetAccountId)
        if (session.intent.channel !== "facebook" && session.intent.channel !== "linkedin") throw new ConnectionFlowError("invalidFlow")
        await session.select(result.pages, this.cipher.seal(JSON.stringify({ ...context, completionToken: result.completionToken }), id))
        return { type: "selection" as const, intentId: id, brandId: session.scope.brandId }
      })
    } catch (error) {
      console.error("[social-connect] callback service failed", {
        intentId: id || null,
        verifiedState,
        code: error instanceof ConnectionFlowError ? error.code : "unknown",
        name: error instanceof Error ? error.name : typeof error,
      })

      if (verifiedState) await this.fail(ownerId, id)
      throw error
    }
  }

  async pages(ownerId: string, intentId: string) {
    if (!isConnectionIntentId(intentId)) throw new ConnectionFlowError("invalidFlow")
    return this.store.transaction(ownerId, { intentId }, async (session) => {
      this.live(session.intent, "select_page")
      this.selection(session.intent)
      await this.activeProfile(session, session.intent)
      return { intentId, brandId: session.scope.brandId, channel: session.intent.channel, pages: session.intent.pages }
    })
  }

  async selectPage(ownerId: string, intentId: string, pageId: string) {
    if (!isConnectionIntentId(intentId)) throw new ConnectionFlowError("invalidFlow")
    let accepted = false
    try {
      return await this.store.transaction(ownerId, { intentId }, async (session) => {
        this.live(session.intent, "select_page")
        const context = this.selection(session.intent)
        const choice = session.intent.pages.find((p) => p.id === pageId)
        if (!choice) throw new ConnectionFlowError("invalidFlow")
        accepted = true
        await this.activeProfile(session, session.intent)
        const target = context.targetAccountId
          ? (await session.accounts.listAccounts(session.scope)).find((a) => a.id === context.targetAccountId) : null
        if (context.targetAccountId && !target) throw new ConnectionFlowError("accountMismatch")
        const account = await this.providers.resolve(session.intent.provider).selectPage(
          session.intent.channel, session.intent.profileRef, context.providerContext, choice, target?.nativeAccountRef ?? null, context.completionToken
        )
        return this.bind(session, account, context.targetAccountId)
      })
    } catch (error) {
      if (accepted) await this.fail(ownerId, intentId)
      throw error
    }
  }

  private async fail(ownerId: string, intentId: string) {
    await this.store.transaction(ownerId, { intentId }, async (session) => {
      if (session.intent && !session.intent.consumedAt) await session.consume("failed")
    })
  }
}
