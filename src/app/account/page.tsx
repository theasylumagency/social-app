import { Policies } from "../policy-links"
import { testingPayments } from "../_server/sandbox"
import Link from "next/link"
import { headers } from "next/headers"
import { getAuth, requireSession } from "../_server/auth"
import { isInternalAdminEmail } from "../../lib/auth/internal-admin"
import { PasswordControl, RevokeOtherSessions, SessionRefresh, SignOutButton } from "./account-controls"

export const metadata = { title: "ანგარიში — UNDA", robots: { index: false, follow: false } }

export default async function AccountPage() {
  const session = await requireSession("/account")
  const accounts = await getAuth().api.listUserAccounts({ headers: await headers() })
  return <main className="account-shell">
    <SessionRefresh />
    <div className="account-topline"><Link href="/">← პირადი კაბინეტი</Link><div className="account-menu">{!testingPayments() && isInternalAdminEmail(session.user.email) ? <Link href="/admin">Operations Console</Link> : null}<SignOutButton /></div></div>
    <span className="eyebrow">UNDA ანგარიში</span><h1>ანგარიშის პარამეტრები</h1><p className="account-identity">{session.user.name} · {session.user.email}</p>
    <div className="account-card"><Link href="/subscription">{testingPayments() ? "გამოწერა და ტარიფები →" : "გამოწერა, განახლება და გადახდები →"}</Link><PasswordControl email={session.user.email} hasPassword={accounts.some((account) => account.providerId === "credential")} hasGoogle={accounts.some((account) => account.providerId === "google")} /><RevokeOtherSessions /></div>
    <Policies/>
  </main>
}
