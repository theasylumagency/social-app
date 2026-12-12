import Link from "next/link"
import { redirect } from "next/navigation"
import { SessionRefresh, SignOutButton } from "../../account/account-controls"
import { verified,orders } from "../../_server/sandbox"
import { selection } from "../../../lib/billing/orders"
import { Policies } from "../../policy-links"
import { BrandDraft } from "./controls"

export function Shell({name,children}:{name:string;children:React.ReactNode}){
  return <main className="checkout">
    <SessionRefresh/>
    <header><a href="https://unda.pro/" className="unda-logo">UNDA</a><Link href="/cabinet">პირადი კაბინეტი</Link><SignOutButton/></header>
    <section className="checkout-card">
      <div className="checkout-meta"><b>UNDA Social</b><span>{name}</span></div>
      {children}
    </section>
    <Policies/>
  </main>
}

export async function FirstBrand(){
  const user=await verified("/onboarding")
  const store=orders()
  const order=await store.read(user.id)
  if(order?.state!=="approved"||order.demo_refund_at||order.demo_expired_at) redirect("/cabinet?tab=brand")
  const q=selection(order.plan,order.period)!
  const draft=await store.draft(user.id)
  return <Shell name={user.name}>
    <p className="test-badge">სატესტო გადახდა დადასტურებულია · {q.name} · {q.period==="month"?"თვიური":"წლიური"}</p>
    <h1>ბრენდის გაცნობა</h1>
    <p>მიუთითე ვებსაიტი ან მოკლედ აღწერე შენი საქმიანობა.</p>
    <BrandDraft {...draft}/>
    <p className="auth-helper">მონახაზი შენს ანგარიშზე დარჩება. სრული AI ანალიზი და პოსტების გამოქვეყნება ამ ეტაპზე გამორთულია.</p>
  </Shell>
}
