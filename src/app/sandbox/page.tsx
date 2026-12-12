import Link from "next/link"
import { redirect } from "next/navigation"
import { orders,verified } from "../_server/sandbox"
import { active,selection } from "../../lib/billing/orders"
import { CheckStatus,CopyTestCard } from "./_parts/controls"
import { Shell } from "./_parts/shell"

export const metadata={title:"სატესტო გადახდა · UNDA Social",robots:{index:false,follow:false}}
export default async function Checkout({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}){
  const args=await searchParams
  const chosen=selection(args.plan,args.period)
  const user=await verified(chosen?`/cabinet?plan=${chosen.plan}&period=${chosen.period}`:"/cabinet",!!chosen)
  const order=await orders().read(user.id)
  const saved=order && selection(order.plan,order.period)
  const q=(active(order)?saved:chosen??saved)??selection("solo","month")!
  const approved=order?.state==="approved"&&active(order), pending=order?.state==="processing", resume=order?.state==="created"
  if(approved && args.result!=="1" && args.summary!=="1") redirect("/onboarding")
  const title=approved?"გადახდა დადასტურდა":pending?"ველოდებით დასტურს":resume?"გადახდა არ დასრულებულა":"ბარათით გადახდა"
  return <Shell name={user.name}>
    <p className="test-badge">ანგარიში დადასტურებულია · გადახდა სატესტოა</p>
    <h1>{title}</h1>
    {args.issue==="limit"?<p role="alert">ერთ საათში დასაშვებია ხუთი სატესტო შეკვეთა. სცადე მოგვიანებით.</p>:
      args.issue==="gateway"?<p role="alert">Flitt-თან დაკავშირება ვერ მოხერხდა. სცადე ხელახლა.</p>:
      order?.demo_refund_at?<p>დაბრუნების სიმულაცია დასრულდა. თანხა არ ჩამოგჭრია.</p>:order && !active(order)?<p role="alert">{order.state==="declined"?"გადახდა უარყოფილია.":"წინა შეკვეთა გაუქმდა ან ვადა გაუვიდა."} შეგიძლია ხელახლა სცადო.</p>:null}
    <div className="order-plan"><div><strong>{q.name}</strong><small>{q.brands}</small></div>
      <div><strong>{q.price.toLocaleString("fr-FR")} ₾</strong><small>{q.period==="year"?"წელიწადში":"თვეში"}</small></div></div>
    {approved?<><p>თანხა არ ჩამოგეჭრა. რეალური გამოწერა არ გააქტიურებულა.</p>
      <Link className="auth-primary" href="/onboarding">სამუშაო სივრცეში შესვლა →</Link></>:
    pending?<><p>Flitt-ის პასუხს ვამოწმებთ. ახალი შეკვეთა არ შეიქმნება.</p><CheckStatus/></>:
    <>
      {resume?<p>შეგიძლია გააგრძელო იგივე შეკვეთა.</p>:<a className="auth-text-button" href="https://unda.pro/social/#pricing">ტარიფის შეცვლა</a>}
      <div className="test-card"><div><strong>სატესტო Visa</strong><CopyTestCard/></div>
        <b>4444 5555 1111 6666</b><div><span>ვადა 12/30</span><span>CVV 123</span></div></div>
      <p>Flitt-ზე გამოიყენე მხოლოდ ეს სატესტო ბარათი. თანხა არ ჩამოგეჭრება.</p>
      <p className="auth-helper">პირველი რეალური გამოწერისას მოქმედებს <a href="https://unda.pro/refunds">თანხის დაბრუნების 30-დღიანი გარანტია</a>. სატესტო გადახდა ამ ვადას არ იწყებს.</p>
      <form method="post" action="/sandbox/pay">
        <input type="hidden" name="plan" value={q.plan}/><input type="hidden" name="period" value={q.period}/>
        <button className="auth-primary">{resume?"გადახდის გაგრძელება":"Flitt-ზე გადასვლა"} ↗</button>
      </form>
      {resume && <a href="/sandbox?result=1" className="auth-text-button">სტატუსის შემოწმება</a>}
    </>}
  </Shell>
}
