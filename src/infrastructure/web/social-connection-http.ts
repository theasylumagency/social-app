import { ConnectionFlowError } from "../../application/social-connections/connection-flow"
import { connectionNotice } from "../../application/social-connections/connection-notice"
import type { SocialConnectionService } from "../../application/social-connections/service"

const privateHeaders = { "cache-control": "private, no-store", "referrer-policy": "no-referrer" }
type Session = { user: { id: string; emailVerified: boolean }; session: { id: string } }
type Dependencies = {
  authenticate(request: Request): Promise<{ error: Response } | { session: Session }>
  session(request: Request): Promise<Session | null>
  service(sessionId: string): SocialConnectionService
  origin(): string
  rememberBrand(brandId: string): Promise<void>
}

async function body(request: Request): Promise<Record<string, unknown>> {
  const reader = request.body?.getReader()
  if (!reader) throw new ConnectionFlowError("invalidFlow")
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > 4000) { await reader.cancel(); throw new ConnectionFlowError("invalidFlow") }
      chunks.push(chunk.value)
    }
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    if (!value || typeof value !== "object" || Array.isArray(value)) throw Error()
    return value as Record<string, unknown>
  } catch { throw new ConnectionFlowError("invalidFlow") }
  finally { reader.releaseLock() }
}
function failure(error: unknown) {
  const code = error instanceof ConnectionFlowError ? error.code : "unavailable"
  return Response.json({ code, message: connectionNotice(code) ?? "ანგარიშის დაკავშირება ვერ დასრულდა. სცადეთ თავიდან." },
  { status: code === "unavailable" || code === "providerLimit" ? 503 : code === "rateLimited" ? 429 : 422, headers: privateHeaders })
}
function disconnectFailure(error: unknown) {
  const code = error instanceof ConnectionFlowError ? error.code : "unavailable"
  return Response.json({ code, message: code === "accountMismatch" || code === "invalidFlow"
    ? "ეს სოციალური ანგარიში ვერ მოიძებნა." : "კავშირის გაუქმება ვერ დასრულდა. სცადეთ მოგვიანებით." },
  { status: code === "unavailable" ? 503 : 422, headers: privateHeaders })
}

/** Shared request adapter keeps production auth hooks and tests on the same route logic. */
export function createSocialConnectionHttp(deps: Dependencies) {
  return {
    async begin(request: Request, platform: string) {
      const access = await deps.authenticate(request)
      if ("error" in access) return access.error
      try {
        if (platform !== "facebook" && platform !== "instagram" && platform !== "linkedin") throw new ConnectionFlowError("invalidFlow")
        const input = await body(request)
        if (typeof input.brandId !== "string" || (input.accountId !== undefined && (typeof input.accountId !== "string" || input.accountId.length > 160))) throw new ConnectionFlowError("invalidFlow")
        const result = await deps.service(access.session.session.id).begin(access.session.user.id, input.brandId, platform, input.accountId ?? null)
        if ("connected" in result) await deps.rememberBrand(input.brandId)
        return Response.json(result, { headers: privateHeaders })
      } catch (error) {
        if (error instanceof ConnectionFlowError && error.code === "providerLimit") {
          console.error("[social-connect] provider limit", { operation: "begin", channel: platform, status: 402 })
        }
        return failure(error)
      }
    },
    async disconnect(request: Request) {
      const access = await deps.authenticate(request)
      if ("error" in access) return access.error
      try {
        const input = await body(request)
        if (typeof input.brandId !== "string" || typeof input.accountId !== "string") throw new ConnectionFlowError("invalidFlow")
        const result = await deps.service(access.session.session.id).disconnect(access.session.user.id, input.brandId, input.accountId)
        await deps.rememberBrand(result.brandId)
        return Response.json({ outcome: result.outcome }, { headers: privateHeaders })
      } catch (error) { return disconnectFailure(error) }
    },
    async callback(request: Request) {
      const origin = deps.origin()
      const session = await deps.session(request)
      let location = new URL("/workspace/connections?connection=failed", origin)
      if (!session?.user.emailVerified) location = new URL("/login?next=%2Fworkspace%2Fconnections", origin)
      else {
        try {
          if (request.url.length > 24_000) throw new ConnectionFlowError("invalidFlow")
          const query = new URL(request.url).searchParams
          for (const key of query.keys()) if (query.getAll(key).length > 1) throw new ConnectionFlowError("invalidFlow")
          const result = await deps.service(session.session.id).callback(session.user.id, query)
          await deps.rememberBrand(result.brandId)
          location = new URL("/workspace/connections", origin)
          if (result.type === "selection") location.searchParams.set("intent", result.intentId)
          else location.searchParams.set("connection", "connected")
        } catch (error) {
          if (error instanceof ConnectionFlowError && connectionNotice(error.code)) location.searchParams.set("connection", error.code)
        }
      }
      return new Response(null, { status: 303, headers: { ...privateHeaders, location: location.href } })
    },
    async pages(request: Request) {
      const session = await deps.session(request)
      if (!session?.user.emailVerified) return Response.json({ message: "გაგრძელებისთვის შედით ანგარიშში." }, { status: 401, headers: privateHeaders })
      try { return Response.json(await deps.service(session.session.id).pages(session.user.id, new URL(request.url).searchParams.get("intent") ?? ""), { headers: privateHeaders }) }
      catch (error) { return failure(error) }
    },
    async select(request: Request) {
      const access = await deps.authenticate(request)
      if ("error" in access) return access.error
      try {
        const input = await body(request)
        if (typeof input.intentId !== "string" || typeof input.pageId !== "string" || input.pageId.length > 160) throw new ConnectionFlowError("invalidFlow")
        const result = await deps.service(access.session.session.id).selectPage(access.session.user.id, input.intentId, input.pageId)
        await deps.rememberBrand(result.brandId)
        return Response.json({ redirect: "/workspace/connections?connection=connected" }, { headers: privateHeaders })
      } catch (error) { return failure(error) }
    },
  }
}
