import { cookies } from "next/headers"
import { SessionRefresh, SignOutButton } from "../account/account-controls"
import { CabinetShell } from "../cabinet/theme"
import { Policies } from "../policy-links"
import "../cabinet/palette.css"
import "../cabinet/report-dock.css"

export async function ReportFrame({name, children}: {name:string; children:React.ReactNode}) {
  const mode=(await cookies()).get("unda-theme")?.value
  return <CabinetShell initial={mode==="light"||mode==="dark"?mode:"auto"}
    header={<SignOutButton/>} dock={{name}}>
    <div className="cab-body">
      <main className="cab-main"><SessionRefresh/>{children}</main>
    </div>
    <Policies/>
  </CabinetShell>
}
