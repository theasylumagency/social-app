import type { Pool } from "pg"
import { SUBSCRIPTION_PLANS } from "../../application/subscriptions/catalog.mjs"
import { paymentHistory } from "../../lib/billing/payments"

const states:Record<string,string> = {
  pending:"დადასტურების მოლოდინში", approved:"გადახდილია", declined:"უარყოფილია",
  refunded:"თანხა დაბრუნდა", partial:"ნაწილობრივ დაბრუნდა", refund_pending:"დაბრუნება მუშავდება",
  review:"მოწმდება", cancelled:"გაუქმებულია",
}
const labels:Record<string,string> = {offer:"პერსონალური შეთავაზება",upgrade:"პაკეტის გაფართოება",plan:"პაკეტი"}
const date=new Intl.DateTimeFormat("ka-GE",{timeZone:"Asia/Tbilisi",year:"numeric",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"})
export async function PaymentHistory({pool,owner}:{pool:Pool;owner:string}) {
  const rows=await paymentHistory(pool,owner)
  if(!rows.length)return null
  return <details className="cab-panel pay-history">
    <summary>გადახდების ისტორია</summary>
    {rows.map((r,i)=>{
      const plan=r.plan&&SUBSCRIPTION_PLANS[r.plan as keyof typeof SUBSCRIPTION_PLANS]?.name
      return <div className="pay-record" key={i}>
        <div><strong>{r.kind==="credits"?r.quantity+" კრედიტი":plan+" · "+labels[r.kind]}</strong>
          <small>{date.format(r.created_at)}</small></div>
        <div><strong>{(r.amount/100).toFixed(2).replace(".",",")} ₾</strong>
          <small>{states[r.state]??"მოწმდება"}</small></div>
      </div>
    })}
    {rows.length===30&&<small>ნაჩვენებია ბოლო 30 ოპერაცია.</small>}
  </details>
}
