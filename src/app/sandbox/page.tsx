import Link from "next/link"
import { redirect } from "next/navigation"
import { orders,verified } from "../_server/sandbox"
import { selection,upgradeAmount,personal } from "../../lib/billing/orders"
import { CheckStatus,CopyTestCard } from "./_parts/controls"
import { Shell } from "./_parts/shell"
import { SiteBenefit } from "../cabinet/site-benefit"
import { GUARANTEE_USED } from "../cabinet/subscription"
import { ownerGuaranteeUsed } from "../../lib/brand/claims"
import { getDatabasePool } from "../_server/database"
import "../cabinet/site-benefit.css"

export const metadata={title:"სატესტო გადახდა · UNDA Social",robots:{index:false,follow:false}}
export default async function Checkout({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}){
  const args=await searchParams
  const chosen=selection(args.plan,args.period)
  const user=await verified(chosen?`/cabinet?plan=${chosen.plan}&period=${chosen.period}`:"/cabinet",!!chosen)
  const {current,pending:open,last:order}=await orders().account(user.id,args.result==="1")
  if(personal(current)||current?.refund_requested_at)redirect("/cabinet?tab=subscription")
  const diff=current&&chosen?upgradeAmount(current,chosen):null
  const approved=current&&order?.id===current.id&&args.result==="1"
  const failed=order&&["declined","expired","reversed"].includes(order.state)
  if(!open&&!approved&&current&&!diff&&!(failed&&args.result==="1"))redirect("/cabinet?tab=subscription")
  const saved=order&&selection(order.plan,order.period)
  const q=((open||args.result==="1")?saved:chosen??saved)??selection("solo","month")!
  const pending=open?.state==="processing",resume=open?.state==="created"
  const canRenew=await orders().renewalReady()
  const guaranteeUsed=await ownerGuaranteeUsed(getDatabasePool(),user.id,true)
  const amount=open?.amount??diff??q.amount
  const title=approved?"გადახდა დადასტურდა":pending?"ველოდებით დასტურს":resume?"გადახდა არ დასრულებულა":current?"ტარიფის გაზრდა":"ბარათით გადახდა"
  return <Shell name={user.name}>
    <p className="test-badge">ანგარიში დადასტურებულია · გადახდა სატესტოა</p>
    <h1>{title}</h1>
    {args.issue==="limit"?<p role="alert">ერთ საათში დასაშვებია ხუთი სატესტო შეკვეთა. სცადე მოგვიანებით.</p>:
      args.issue==="gateway"?<p role="alert">Flitt-თან დაკავშირება ვერ მოხერხდა. სცადე ხელახლა.</p>:
      order?.demo_refund_at?<p>წინა გამოწერა გაუქმებულია. თანხა არ ჩამოგჭრია.</p>:failed?<p role="alert">{order.state==="declined"?"გადახდა უარყოფილია.":"წინა შეკვეთა გაუქმდა ან ვადა გაუვიდა."} შეგიძლია ხელახლა სცადო.</p>:null}
    <div className="order-plan"><div><strong>{q.name}</strong><small>{q.brands}</small></div>
      <div><strong>{q.price.toLocaleString("fr-FR")} ₾</strong><small>{q.period==="year"?"წელიწადში":"თვეში"}</small></div></div>
    {!(failed&&current&&args.result==="1")&&<SiteBenefit period={q.period} checkoutPlan={q.plan}/>}
    {approved?<><p>თანხა არ ჩამოგეჭრა. არჩეული ტარიფი უკვე მოქმედებს შენს სამუშაო სივრცეში.</p>
      {current.save_card&&!current.token_box&&<p role="alert">ავტომატური განახლება ვერ ჩაირთო. შენს გადახდას ერთჯერადად ვთვლით.</p>}
      <Link className="auth-primary" href="/cabinet">სამუშაო სივრცეში შესვლა →</Link></>:
    failed&&current&&args.result==="1"?<><p>მოქმედი ტარიფი უცვლელია.</p><Link href="/cabinet?tab=subscription" className="auth-primary">გამოწერის მართვა →</Link></>:
    pending?<><p>Flitt-ის პასუხს ვამოწმებთ. ახალი შეკვეთა არ შეიქმნება.</p><CheckStatus/></>:
    <>
      {current&&<p>დარჩენილი დღეებისთვის გადასახდელი სხვაობაა <b>{(amount/100).toFixed(2)} ₾</b>. მიმდინარე პერიოდის დასრულების თარიღი უცვლელია. დაგეგმილი ცვლილება გაუქმდება.</p>}
      {resume?<p>შეგიძლია გააგრძელო იგივე შეკვეთა.</p>:<a className="auth-text-button" href={"/cabinet?tab=subscription&plan="+q.plan+"&period="+q.period+"#plans"}>ტარიფის შეცვლა</a>}
      <div className="test-card"><div><strong>სატესტო Visa</strong><CopyTestCard/></div>
        <b>4444 5555 1111 6666</b><div><span>ვადა 12/30</span><span>CVV 123</span></div></div>
      <p>გამოიყენე მხოლოდ ზემოთ მითითებული სატესტო ბარათი. პირადი ბარათის მონაცემები არ შეიყვანო.</p>
      <p className="auth-helper">{guaranteeUsed?GUARANTEE_USED:<>პირველი რეალური გამოწერისას მოქმედებს <a href="/refunds">თანხის დაბრუნების 30-დღიანი გარანტია</a>. გარანტია ერთ ბრენდზე ერთხელ მოქმედებს. სატესტო გადახდა ამ ვადას არ იწყებს.</>}</p>
      <form method="post" action="/sandbox/pay">
        <input type="hidden" name="plan" value={q.plan}/><input type="hidden" name="period" value={q.period}/>
        <input type="hidden" name="current" value={current?.id??""}/><input type="hidden" name="amount" value={amount}/>
        {resume&&open?.save_card&&canRenew&&<input type="hidden" name="renew" value="yes"/>}
        {!canRenew?<p>სატესტო გადახდა ერთჯერადია. ავტომატური განახლება ჯერ ხელმისაწვდომი არ არის.</p>:!resume?<label className="test-renew">
          <input type="checkbox" name="renew" value="yes"/>
          <span>მსურს სატესტო ავტომატური განახლება · {q.price} ₾ {q.period==="year"?"წელიწადში":"თვეში"}. ვეთანხმები Flitt-ის სატესტო ბარათის შენახვას. განახლების გამორთვა შემიძლია კაბინეტში.</span>
        </label>:<p>{open?.save_card?"სატესტო ავტომატური განახლება არჩეულია.":"ეს გადახდა ერთჯერადია."}</p>}
        {canRenew&&!resume&&<p className="auth-helper">თუ არ მონიშნავ, ეს პაკეტი ავტომატურად არ განახლდება.</p>}
        {current?.demo_renew&&<p className="auth-helper">გადახდის დადასტურებისას წინა პაკეტის განახლება შეწყდება.</p>}
        <button className="auth-primary">{resume?"გადახდის გაგრძელება":"Flitt-ზე გადასვლა"} ↗</button>
      </form>
      {resume && <a href="/sandbox?result=1" className="auth-text-button">სტატუსის შემოწმება</a>}
    </>}
  </Shell>
}
