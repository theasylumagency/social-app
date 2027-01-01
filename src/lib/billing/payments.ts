import type {Pool, PoolClient} from "pg"
import * as bog from "./bog.mjs"
import {betaMember} from "../auth/beta"
import type {PriceRule} from "./plan-prices"

// One server-side choice for all NEW purchases. BILLING_MODE is the old
// cabinet/Flitt compatibility flag. It cannot switch a live checkout to test.
export function paymentMode(env: NodeJS.ProcessEnv = process.env) {
  const mode = env.UNDA_PAYMENT_MODE
  if (mode !== undefined) return mode === "live" || mode === "test" ? mode : "off"
  if (env.NODE_ENV === "production") {
    return env.BETTER_AUTH_URL?.replace(/\/$/,"") === "https://app.unda.pro" ? "live" : "off"
  }
  return env.NODE_ENV === "test" || env.BILLING_MODE === "flitt-sandbox" ? "test" : "off"
}
export const isLive = () => paymentMode() === "live"
export const isTest = () => paymentMode() === "test"

// Adapters own their receipt checks, allowed hosts and return/callback paths.
// The registry is deliberately closed. Adding a bank requires a tested adapter.
const gateways = {
  bog: {provider:"bog", ...bog, recurring:false, savedCards:false} as const,
}
export type Gateway = (typeof gateways)[keyof typeof gateways]
export function gatewayFor(provider:string):Gateway {
  if (!Object.hasOwn(gateways,provider)) throw Error("Unknown payment provider")
  return gateways[provider as keyof typeof gateways]
}
export function checkoutDestination(destination:string) {
  const bank=Object.values(gateways).find(gateway=>gateway.acceptsDestination(destination))
  if(!bank)throw Error("Unexpected checkout destination")
  return new URL(destination)
}

export function liveGateway():Gateway|null {
  if (!isLive()) return null
  const key=process.env.UNDA_PAYMENT_PROVIDER ?? "bog"
  if (!Object.hasOwn(gateways,key)) return null
  const gateway=gatewayFor(key)
  return gateway.configured() ? gateway : null
}

// The old single-workspace rule now grants a discount only. Everyone else
// eligible for the cabinet gets the standard catalog price. Lock the same
// verified owner and existing concession again before issuing the order.
export type PlanAccess = {workspace:string; email:string; divisor:PriceRule}
export async function liveAccount(db:Pool|PoolClient,user:string,lock=false):Promise<PlanAccess|null> {
  if(!isLive() || !betaMember(user))return null
  const account=(await db.query<{workspace:string;email:string}>(`SELECT w.id AS workspace,lower(u.email) AS email
    FROM workspaces w JOIN auth_user u ON u.id=w.owner_user_id WHERE u.id=$1 AND u."emailVerified"`+
    (lock?" FOR SHARE OF u,w":""),[user])).rows[0]
  if (!account) return null
  const rule=(await db.query<{divisor:number;enabled:boolean}>(`SELECT divisor,enabled FROM bog_plan_access
    WHERE workspace_id=$1 AND owner_id=$2`+(lock?" FOR SHARE":""),[account.workspace,user])).rows[0]
  const divisor=rule?.enabled ? rule.divisor : 1
  return divisor===1||divisor===100 ? {...account,divisor} : null
}

export async function paymentHistory(pool:Pool,owner:string) {
  return (await pool.query<{kind:string;amount:number;state:string;created_at:Date;quantity:number|null;plan:string|null}>(
    `SELECT h.kind,h.amount,h.state,h.created_at,h.quantity,h.plan
       FROM payment_history h JOIN workspaces w ON w.id=h.workspace_id
       JOIN auth_user u ON u.id=w.owner_user_id AND u."emailVerified"
      WHERE w.owner_user_id=$1 ORDER BY h.created_at DESC,h.id DESC LIMIT 30`,[owner])).rows
}
