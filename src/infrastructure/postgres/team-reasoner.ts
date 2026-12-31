import { AssistantLedgerFailure, createSharedAssistant, type AssistantScope } from "../../application/team/shared-assistant"
import type { Pool } from "pg"
import { betaMember } from "../../lib/auth/beta"
import { createBrandReasoner } from "../models/brand-reasoning"
import { freeGrant } from "./studio-access"
import { teamStore } from "./team-profile"

// Only existing, authenticated paid workers opt in. No public profile route,
// no team writes from standalone experiments or free and private previews.
export function createTeamReasoner(pool: Pool, owner: string, record: Parameters<typeof createBrandReasoner>[0],
  options: Parameters<typeof createBrandReasoner>[1] = {}, scope?:AssistantScope) {
  const enabled = process.env.NODE_ENV === "production" && process.env.UNDA_ACCESS_MODE === "closed-beta" &&
    betaMember(owner) && !freeGrant()
  const assistant = scope && !freeGrant() ? createSharedAssistant(scope, createBrandReasoner(async run=>{
    try { await record(run) }
    catch (cause) { throw new AssistantLedgerFailure("Assistant usage could not be recorded",{cause}) }
  }, {
    model: process.env.OPENAI_ASSISTANT_MODEL?.trim() || "gpt-6.2-sol", reasoningEffort:"low",
    requestTimeoutMs:15000, singleAttempt:true, maxOutputTokens:350,
    ...(options.fetch ? {fetch:options.fetch} : {}), ...(options.apiKey ? {apiKey:options.apiKey} : {}),
  })) : undefined
  const teamContext=freeGrant() || process.env.UNDA_TEAM_CACHE==="off" ? undefined : options.teamContext
  return createBrandReasoner(record, { ...options, teamContext, assistant, team: enabled ? teamStore(pool,owner) : undefined })
}
