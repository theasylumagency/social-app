import Link from "next/link"
import { brandLimit, personal, type Membership } from "../../lib/billing/orders"

const addBrandHref="/cabinet?tab=brand&add=1#profile"

// An explicit create URL must never fall back to editing the selected brand,
// even when another tab just used the last place or a reduction was scheduled.
export function brandEditorMode(add:boolean,count:number,limit:number) {
  if(!add&&count>0)return "edit"
  return count<limit?"create":"full"
}

export function BrandSlots({membership:m,count,bank=false,pending=false,adding=false,tab}:{
  membership:Membership; count:number; bank?:boolean; pending?:boolean; adding?:boolean
  tab:"overview"|"brand"|"subscription"
}){
  const limit=brandLimit(m)
  const remaining=limit-count
  if(remaining>0){
    // With no active brand the cabinet already shows the first-brand form or prompt.
    if(adding||limit===1||(!count&&tab!=="subscription"))return null
    return <div className="cab-actions">
      <Link className="cab-button" prefetch={false} href={addBrandHref}>+ ბრენდის დამატება</Link>
      <span className="cab-help">{count} / {limit} ბრენდი · თავისუფალია {remaining} ადგილი</span>
    </div>
  }
  if(tab!=="brand"||(!adding&&m.access_plan==="solo"))return null
  const manager=m.access_plan==="studio"&&(bank||!personal(m))&&!m.refund_requested_at
  const seats="/cabinet?tab=subscription"+(!m.next_plan&&!pending?"&slots="+(limit+1):"")+"#manager-seats"
  return <div className="cab-actions" id={adding?"profile":undefined}>
    <span role="status">{count} / {limit} ბრენდი · {m.next_plan?"ლიმიტი შევსებულია დაგეგმილი ცვლილების გათვალისწინებით":"ყველა ადგილი დაკავებულია"}</span>
    {manager&&<Link className="cab-button" prefetch={false} href={seats}>
      {pending?"გადახდის ნახვა":m.next_plan?"დაგეგმილი ცვლილების ნახვა":limit===9?"Agency-ზე გადასვლა":"ადგილის დამატება"}
    </Link>}
    <Link href="/cabinet?tab=brand&brands=1#my-brands">ბრენდების მართვა</Link>
    {adding&&<Link href="/cabinet?tab=brand">უკან</Link>}
  </div>
}
