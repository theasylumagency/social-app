import Link from "next/link"
import { SessionRefresh, SignOutButton } from "../../account/account-controls"
import { Policies } from "../../policy-links"

export function Shell({name,children}:{name:string;children:React.ReactNode}){
  return <main className="checkout">
    <SessionRefresh/>
    <header><a href="/cabinet" className="unda-logo">UNDA</a><Link href="/cabinet">პირადი კაბინეტი</Link><SignOutButton/></header>
    <section className="checkout-card">
      <div className="checkout-meta"><b>UNDA Social</b><span>{name}</span></div>
      {children}
    </section>
    <Policies/>
  </main>
}

