import "server-only"
import { hasSubscription } from "../../infrastructure/postgres/subscription-store"
import { authOrigin } from "../../lib/auth/environment"
import { SocialConnectionService } from "../../application/social-connections/service"
import { SocialProviderRegistry } from "../../application/social-connections/provider-registry"
import { PostgresSocialConnectionFlowStore } from "../../infrastructure/postgres/social-connection-flow-store"
import { createZernioClient } from "../../infrastructure/zernio/client"
import { createZernioConnectionProvider } from "../../infrastructure/zernio/connect"
import { createConnectionContextCipher } from "../../infrastructure/zernio/connection-context"
import { readZernioEnvironment } from "../../infrastructure/zernio/environment"
import { createSocialConnectionHttp } from "../../infrastructure/web/social-connection-http"
import { sandboxStore } from "../../lib/billing/orders"
import { authenticateAccountRequest, getAuth } from "./auth"
import { getDatabasePool } from "./database"
import { rememberBrand } from "./active-brand"

export function socialConnectionsAvailable() {
  try { const env = readZernioEnvironment(); return Boolean(env.apiKey && env.connectionContextKey) } catch { return false }
}
function service(sessionId: string) {
  const env = readZernioEnvironment()
  if (!env.apiKey || !env.connectionContextKey) throw new Error("Social connections are not configured")
  return new SocialConnectionService(new PostgresSocialConnectionFlowStore(getDatabasePool()),
    new SocialProviderRegistry([["zernio", createZernioConnectionProvider(createZernioClient(env), env.applicationOrigin)]]),
    createConnectionContextCipher(env.connectionContextKey), env.applicationOrigin, sessionId, channel => channel === "linkedin")
}
async function allowed(owner:string,disconnect=false) {
  const pool=getDatabasePool()
  if(!socialConnectionsAvailable())return false
  if(disconnect)return true
  if(process.env.BILLING_MODE!=="flitt-sandbox")return hasSubscription(pool,owner)
  return !!(await sandboxStore(pool).account(owner)).current
}
export const socialConnectionHttp = createSocialConnectionHttp({
  authenticate:async request=>{
    const access=await authenticateAccountRequest(request)
    if(access.error)return access
    return await allowed(access.session.user.id,new URL(request.url).pathname==="/api/social/connections/disconnect")
      ?access:{error:Response.json({message:"კავშირებზე წვდომა არ არის აქტიური."},{status:403})}
  },
  session:async request=>{
    const s=await getAuth().api.getSession({headers:request.headers})
    return s?.user.emailVerified&&await allowed(s.user.id)?s:null
  },service,origin:authOrigin,rememberBrand
})
