import { studyAdmin } from "../../lib/brand/study-metrics"
import { getFreeStudy } from "../../lib/brand/free-study"
import { orders } from "../_server/sandbox"
import { getDatabasePool } from "../_server/database"
import { subscribed } from "../../lib/brand/access"
import { profiles } from "../../lib/billing/workspace"
import { Frame } from "../cabinet/frame"
import { CabinetDock } from "../cabinet/theme"
import { cabinetLinks } from "../cabinet/dock-links"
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
  if(testingPayments()){
    const pool=getDatabasePool(),active=await subscribed(pool,session.user.id)
    const study=active?null:await getFreeStudy(pool,session.user.id)
    const previous=!active&&(await profiles(pool,session.user.id)).length>0&&
      (!study||!!await orders().first(session.user.id))
    return <Frame name={session.user.name||"ანგარიში"} paid={active} tab="account">
    <CabinetDock name={session.user.name||"ანგარიში"} links={cabinetLinks("account",active,"",!!(study?.result||study?.previous),!!(study?.result??study?.previous)?.short)}/>
    <div><h1>პარამეტრები</h1><p className="account-identity">{session.user.name} · {session.user.email}</p></div>
    <div className="account-card">
      <PasswordControl email={session.user.email} hasPassword={accounts.some(a=>a.providerId==="credential")} hasGoogle={accounts.some(a=>a.providerId==="google")}/>
      <RevokeOtherSessions/>
    </div>
    {isInternalAdminEmail(session.user.email)&&<Link href="/admin" prefetch={false}>პროექტის ადმინი →</Link>}
    {studyAdmin(session.user)&&<Link href="/cabinet?tab=study-stats" prefetch={false}>უფასო კვლევების სტატისტიკა →</Link>}
    {previous&&<div className="cab-actions"><Link href="/cabinet?tab=connections">კავშირების მართვა</Link><Link href="/cabinet?tab=brand">ბრენდების მართვა</Link></div>}
  </Frame>
  }
  return <main className="account-shell">
    <SessionRefresh />
    <div className="account-topline"><Link href="/">← პირადი კაბინეტი</Link><div className="account-menu">{!testingPayments() && isInternalAdminEmail(session.user.email) ? <Link href="/admin">Operations Console</Link> : null}<SignOutButton /></div></div>
    <span className="eyebrow">UNDA ანგარიში</span><h1>ანგარიშის პარამეტრები</h1><p className="account-identity">{session.user.name} · {session.user.email}</p>
    <div className="account-card"><Link href="/subscription">{testingPayments() ? "გამოწერა და ტარიფები →" : "გამოწერა, განახლება და გადახდები →"}</Link><PasswordControl email={session.user.email} hasPassword={accounts.some((account) => account.providerId === "credential")} hasGoogle={accounts.some((account) => account.providerId === "google")} /><RevokeOtherSessions /></div>
    <Policies/>
  </main>
}
