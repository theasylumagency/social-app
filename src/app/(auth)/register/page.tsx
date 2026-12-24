import { redirect } from "next/navigation"
import { currentSession } from "../../_server/auth"
import { betaClosed } from "../../../lib/auth/beta"
import { availableProviders } from "../../../lib/auth/environment"
import { entryPaths } from "../../../lib/auth/entry"
import { testingPayments } from "../../_server/sandbox"
import { AuthForm } from "../auth-form"

export default async function RegisterPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { next, newUserNext } = entryPaths((await searchParams).next, testingPayments())
  if ((await currentSession())?.user.emailVerified) redirect(next)
  if (betaClosed()) redirect("/")
  return <AuthForm mode="register" next={next} newUserNext={newUserNext} {...availableProviders()} />
}
