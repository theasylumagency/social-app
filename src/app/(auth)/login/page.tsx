import { cookies } from "next/headers"
import { verificationCookie, verificationState } from "../../_server/verification"
import { VerificationStatus } from "./verification-status"
import { redirect } from "next/navigation"
import { currentSession } from "../../_server/auth"
import { betaClosed } from "../../../lib/auth/beta"
import { availableProviders } from "../../../lib/auth/environment"
import { entryPaths } from "../../../lib/auth/entry"
import { testingPayments } from "../../_server/sandbox"
import { AuthForm } from "../auth-form"

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams
  const closedBeta = betaClosed()
  const { next, newUserNext } = entryPaths(params.next, testingPayments())
  if (!closedBeta && params.verified === "1") {
    const state = verificationState(params, (await cookies()).get(verificationCookie)?.value)
    if (state) return <VerificationStatus confirmed={state === "success"} next={next} />
  }
  if ((await currentSession())?.user.emailVerified) redirect(next)
  return <AuthForm mode="login" closedBeta={closedBeta} next={next} newUserNext={closedBeta ? next : newUserNext} {...availableProviders()} {...(typeof params.error === "string" ? { initialError: params.error } : {})} />
}
