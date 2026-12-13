import Link from "next/link"
import { cookies } from "next/headers"
import { SignOutButton,SessionRefresh } from "../account/account-controls"
import { Policies } from "../policy-links"
import { CabinetShell } from "./theme"
import { navigation,subscribed } from "../../lib/brand/access"
import { getDatabasePool } from "../_server/database"
import "./palette.css"

type Props={name?:string; tab:string; children:React.ReactNode; choice?:string; paid?:boolean; owner?:string}
export async function Frame({name,tab,children,choice="",paid,owner}:Props){
  const mode=(await cookies()).get("unda-theme")?.value
  const active=paid??(owner?await subscribed(getDatabasePool(),owner):false)
  const header=name?<><Link href="/account" className="cab-profile">{name}</Link><SignOutButton/></>:
    <><Link href="/login?next=%2Fresearch">შესვლა</Link><Link href="/register?next=%2Fresearch">რეგისტრაცია</Link></>
  return <CabinetShell initial={mode==="light"||mode==="dark"?mode:"auto"} header={header}>
    <div className={name?"cab-body":"cab-public"}>
      {name&&<nav className="cab-menu" data-plan={active?"paid":"free"} aria-label="პირადი კაბინეტი">
        {navigation(active).map(([key,text])=><Link key={key} aria-current={key===tab?"page":undefined}
          href={key==="account"?"/account":key==="research"?(choice?"/research?"+choice.slice(1):"/research"):"/cabinet?tab="+key+choice}>{text}</Link>)}
      </nav>}
      <main className="cab-main">{name&&<SessionRefresh/>}{children}</main>
    </div>
    <Policies/>
  </CabinetShell>
}
