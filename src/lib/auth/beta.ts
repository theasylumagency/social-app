import type { InternalAdapter } from "better-auth"

// This module belongs to server-side authentication only. Invitations refer to
// stable, already-issued account IDs. An address or a new social login cannot
// redeem the invitation by creating another account.
export function betaClosed(): boolean {
  const mode = process.env.UNDA_ACCESS_MODE
  return mode !== undefined && mode !== "open"
}

export function betaMember(id: string): boolean {
  if (!betaClosed()) return true
  if (process.env.UNDA_ACCESS_MODE !== "closed-beta") return false
  const ids = (process.env.UNDA_BETA_MEMBER_IDS || "").split(",")
  return ids.every(value => /^[A-Za-z0-9_.:-]{1,256}$/.test(value)) && ids.includes(id)
}

export function betaEligible(user: { id: string; emailVerified: boolean }): boolean {
  return !betaClosed() || (user.emailVerified === true && betaMember(user.id))
}

// Scope the lookups for one Better Auth request. Sign-in, session middleware,
// password resets and API readers all see out-of-scope users as absent. Keep
// the original adapter unchanged, including across simultaneous OAuth flows.
export function memberLookups(db: InternalAdapter): InternalAdapter {
  let deniedSocialIdentity = false
  return {
    ...db,
    async findSession(token) {
      const found = await db.findSession(token)
      return found && found.session.userId === found.user.id && betaEligible(found.user) ? found : null
    },
    async findSessions(tokens, options) {
      const entries = await db.findSessions(tokens, options)
      return entries.filter(({ session, user }) => session.userId === user.id && betaEligible(user))
    },
    async findUserById(id) {
      const user = await db.findUserById(id)
      return user && betaEligible(user) ? user : null
    },
    async findAccountOwnerByKey(key) {
      const owner = await db.findAccountOwnerByKey(key)
      if (owner?.kind === "owned" && !betaEligible(owner.user)) {
        // An excluded existing OAuth identity must never fall back to linking
        // another member by an email returned from the provider.
        deniedSocialIdentity = true
        return null
      }
      return owner
    },
    async findUserByEmail(email, options) {
      if (deniedSocialIdentity) return null
      const record = await db.findUserByEmail(email, options)
      return record && betaEligible(record.user) ? record : null
    },
  }
}
