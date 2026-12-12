import { redirect } from "next/navigation"
import { currentSession } from "../../_server/auth"
import { availableProviders } from "../../../lib/auth/environment"
import { safeReturnPath } from "../../../lib/auth/policy"
import { testingPayments } from "../../_server/sandbox"
import { AuthForm } from "../auth-form"

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams
  const dest = safeReturnPath(params.next)
  const next = testingPayments() ? dest.replace(/^\/sandbox(?=\?|$)/,"/cabinet") : dest
  if ((await currentSession())?.user.emailVerified) redirect(next)
  return <AuthForm mode="login" next={next} {...availableProviders()} {...(typeof params.error === "string" ? { initialError: params.error } : {})} verified={params.verified === "1"} />
}
