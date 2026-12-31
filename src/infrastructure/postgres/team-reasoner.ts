import type { Pool } from "pg"
import { betaMember } from "../../lib/auth/beta"
import { createBrandReasoner } from "../models/brand-reasoning"
import { freeGrant } from "./studio-access"
import { teamStore } from "./team-profile"

// Only existing, authenticated paid workers opt in. No public profile route,
// no team writes from standalone experiments or free and private previews.
export function createTeamReasoner(pool: Pool, owner: string, record: Parameters<typeof createBrandReasoner>[0],
  options: Parameters<typeof createBrandReasoner>[1] = {}) {
  const enabled = process.env.NODE_ENV === "production" && process.env.UNDA_ACCESS_MODE === "closed-beta" &&
    betaMember(owner) && !freeGrant()
  return createBrandReasoner(record, { ...options, team: enabled ? teamStore(pool,owner) : undefined })
}
