import { cookies } from "next/headers"
import { verificationCookie, verificationState } from "../../_server/verification"
import { VerificationStatus } from "./verification-status"
import { redirect } from "next/navigation"
import { currentSession } from "../../_server/auth"
import { inviteDeadline } from "../../../lib/auth/beta-invite"
import { getDatabasePool } from "../../_server/database"
import { betaClosed } from "../../../lib/auth/beta"
import { availableProviders } from "../../../lib/auth/environment"
import { entryPaths } from "../../../lib/auth/entry"
import { testingPayments } from "../../_server/sandbox"
import { emailEnrollment, emailProofName } from "../../../lib/auth/beta-email"
import { AuthForm, EmailRegistration } from "../auth-form"

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams
  const closedBeta = betaClosed()
  const { next, newUserNext } = entryPaths(params.next, testingPayments())
  if (!closedBeta && params.verified === "1") {
    const state = verificationState(params, (await cookies()).get(verificationCookie)?.value)
    if (state) return <VerificationStatus confirmed={state === "success"} next={next} />
  }
  const requested = params.register === "1"
  const enrollment = closedBeta && process.env.UNDA_BETA_EMAIL_INVITE
    ? await emailEnrollment(getDatabasePool(), requested ? (await cookies()).get(emailProofName)?.value : undefined)
    : null
  if (closedBeta && requested) {
    return <EmailRegistration until={enrollment?.until ?? null} confirmed={!!enrollment?.confirmed} invalid={params.invalid === "1"}/>
  }
  if ((await currentSession())?.user.emailVerified) redirect(next)
  const providers = availableProviders()
  const inviteUntil = closedBeta && providers.google && process.env.UNDA_BETA_GOOGLE_INVITE
    ? await inviteDeadline(getDatabasePool()) : null
  return <AuthForm emailInvite={!!enrollment} inviteUntil={inviteUntil} mode="login" closedBeta={closedBeta} next={next} newUserNext={closedBeta && !inviteUntil ? next : newUserNext} {...providers} {...(typeof params.error === "string" ? { initialError: params.error } : {})} />
}
