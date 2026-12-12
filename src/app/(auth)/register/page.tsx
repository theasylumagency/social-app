import { redirect } from "next/navigation"
import { currentSession } from "../../_server/auth"
import { availableProviders } from "../../../lib/auth/environment"
import { safeReturnPath } from "../../../lib/auth/policy"
import { testingPayments } from "../../_server/sandbox"
import { AuthForm } from "../auth-form"

export default async function RegisterPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const dest = safeReturnPath((await searchParams).next)
  const next = testingPayments() ? dest.replace(/^\/sandbox(?=\?|$)/,"/cabinet") : dest
  if ((await currentSession())?.user.emailVerified) redirect(next)
  return <AuthForm mode="register" next={next} {...availableProviders()} />
}
