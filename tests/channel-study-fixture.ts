import { randomUUID } from "node:crypto"
import type { Pool } from "pg"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import type { Network } from "../src/blueprints/social/strategy/channel-study"
import { runChannelStudy } from "../src/infrastructure/postgres/channel-study"

export function channelReasoner(calls: BrandModelCall[] = []): BrandReasoner {
  return async <T,>(call: BrandModelCall) => {
    calls.push(call)
    return { summary: "კვლევა", evidence: "მონაცემები", advice: "რჩევა", unknown: "დასაზუსტებელი" } as T
  }
}

export async function connectedFixture(db: Pool, owner: string, brand: string, channels: Network[]=["facebook","instagram"]) {
  const profile = randomUUID()
  await db.query("INSERT INTO social_provider_profiles(id,brand_id,provider,provider_profile_ref) VALUES($1,$2,'zernio',$1)",[profile,brand])
  for (const channel of channels) {
    const account = randomUUID()
    await db.query("INSERT INTO social_publishing_accounts(id,brand_id,channel) VALUES($1,$2,$3)",[account,brand,channel])
    await db.query(`INSERT INTO social_provider_account_bindings
      (id,publishing_account_id,brand_id,channel,provider,provider_profile_ref,provider_account_ref,connection_status,connected_at)
      VALUES($1,$1,$2,$3,'zernio',$4,$1,'connected',now())`,[account,brand,channel,profile])
  }
  await runChannelStudy(db,owner,brand,channelReasoner())
}
