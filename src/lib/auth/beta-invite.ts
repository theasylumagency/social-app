import { createHash } from "node:crypto"
import type { InternalAdapter } from "better-auth"
import { APIError, addOAuthServerContext, getOAuthState } from "better-auth/api"
import type { Pool } from "pg"
import { betaMember } from "./beta"
import { internalAdminEmails } from "./internal-admin"

const hash = (value: string) => createHash("sha256").update(value).digest("hex")
const reserved = /^beta_google_[a-f0-9]{64}$/
const disabled = () => new APIError("FORBIDDEN", { code: "signup_disabled", message: "Registration is closed." })

// The operator reserves a fresh random ID on the existing member list. The
// short-lived second setting can subsequently be removed without changing the
// member's ID. No address is ever added to the persistent authorization rule.
function invitation() {
  if (process.env.UNDA_ACCESS_MODE !== "closed-beta") return null
  const raw = process.env.UNDA_BETA_GOOGLE_INVITE
  if (!raw) return null
  const match = /^v1:([1-9]\d{9}):([1-9]\d{9}):([0-9a-f]{64}):([0-9a-f]{64})$/.exec(raw)
  if (!match || match[0] !== raw) return null
  const start = Number(match[1]), until = Number(match[2]), emailHash = match[3]!, nonce = match[4]!
  const now = Math.floor(Date.now() / 1000)
  if (start > now || now >= until || until - start > 3600) return null
  const id = "beta_google_" + hash("unda:beta:google:v1:" + nonce + ":" + emailHash)
  if (id === process.env.META_TRIAL_OWNER_ID || !betaMember(id)) return null
  for (const list of [process.env.UNDA_ADMIN_EMAILS, process.env.UNDA_VISUAL_PILOT_EMAILS]) {
    for (const email of internalAdminEmails(list ?? "")) if (hash(email) === emailHash) return null
  }
  return { id, emailHash, until, tag: hash("unda:invite:" + raw) }
}

// Unique ID, email and OAuth subject constraints also arbitrate concurrent
// attempts. Queries here only determine whether to offer or begin the flow.
async function fresh(pool: Pool) {
  const invite = invitation()
  if (!invite) return null
  const found = await pool.query(`SELECT 1 FROM auth_user WHERE id=$1
    OR encode(sha256(convert_to(lower(btrim(email)), 'UTF8')), 'hex')=$2 LIMIT 1`,
    [invite.id, invite.emailHash])
  return found.rowCount === 0 ? invite : null
}

export async function inviteDeadline(pool: Pool) {
  try { return (await fresh(pool))?.until ?? null } catch { return null }
}

export async function beginInvitation(pool: Pool) {
  const invite = await fresh(pool)
  if (!invite) throw disabled()
  // Better Auth controls serverContext. Browser additionalData cannot supply
  // or replace this tag. Do not carry an address, nonce or membership ID.
  await addOAuthServerContext({ undaGoogleRegistration: invite.tag })
}

async function enrolling() {
  return !!(await getOAuthState())?.serverContext?.undaGoogleRegistration
}

export async function invitedUser(pool: Pool, user: {email: string; emailVerified: boolean},
  path: string | undefined, provider: unknown) {
  if (path !== "/callback/:id" || provider !== "google" || user.emailVerified !== true) throw disabled()
  const state = await getOAuthState()
  const invite = invitation()
  if (!invite || !state || state.link || state.requestSignUp !== true ||
      state.serverContext?.undaGoogleRegistration !== invite.tag ||
      hash(user.email.trim().toLowerCase()) !== invite.emailHash) throw disabled()
  if ((await fresh(pool))?.tag !== invite.tag) throw disabled()
  return { data: { id: invite.id } }
}

// Per-request adapter. Explicit registration never links an existing account
// or silently signs in as somebody else. A reserved account must use its
// original Google subject on later social sign-ins, including after expiry.
export function registrationLookups(raw: InternalAdapter, members: InternalAdapter): InternalAdapter {
  let existingSubject = false
  let social = false
  return {
    ...members,
    async findAccountOwnerByKey(key) {
      social = true
      if (!await enrolling()) return members.findAccountOwnerByKey(key)
      existingSubject = !!(await raw.findAccountOwnerByKey(key))
      return null
    },
    async findUserByEmail(email, options) {
      if (social && await enrolling()) return null
      const found = await members.findUserByEmail(email, options)
      return social && found && reserved.test(found.user.id) ? null : found
    },
    async createUser(...args) {
      if (existingSubject) throw disabled()
      return members.createUser(...args)
    },
  }
}
