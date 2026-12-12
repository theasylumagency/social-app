import { AuthForm } from "../auth-form"
import { safeReturnPath } from "../../../lib/auth/policy"

export default async function ForgotPasswordPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return <AuthForm mode="forgot" next={safeReturnPath((await searchParams).next)} />
}
