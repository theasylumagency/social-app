import Link from "next/link"
import { redirect } from "next/navigation"
import { liveAccount } from "../../lib/billing/plan-checkout"
import { getDatabasePool } from "../_server/database"
import { orders,verified } from "../_server/sandbox"
import { checkoutIntent } from "../../lib/auth/entry"
import { selection,contractSelection,upgradeAmount,personal,isPilotUser } from "../../lib/billing/orders"
import { CheckStatus,CopyTestCard } from "./_parts/controls"
import { Shell } from "./_parts/shell"
import { SiteBenefit } from "../cabinet/site-benefit"
import "../cabinet/site-benefit.css"

export const metadata={title:"სატესტო გადახდა · UNDA Social",robots:{index:false,follow:false}}
const plans="/cabinet?tab=subscription"
export default async function Checkout({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}){
  const args=await searchParams
  const result=args.result==="1"
  const intent=result?null:checkoutIntent(args.plan,args.period,args.extra)
  if(!result&&!intent&&(args.plan!==undefined||args.period!==undefined||args.extra!==undefined))redirect(plans)
  const user=await verified(intent?"/sandbox?"+intent.query:result?"/sandbox?result=1":"/cabinet",!!intent)
  if(await liveAccount(getDatabasePool(),user.id))redirect(plans+(intent?"&"+intent.query:"")+"#plans")
  const {current,pending:open,last:order,readAt}=await orders().account(user.id,result)
  if(personal(current)||current?.refund_requested_at)redirect(plans)
  const chosen=intent&&contractSelection(current,intent.plan,intent.period,intent.extra)
  if(intent&&!chosen)redirect(plans)
  const seats=intent?.plan==="studio"&&current?.access_plan==="studio"?plans+"&"+intent.query+"#manager-seats":null
  if(!open&&intent){
    if(current?.merchant_id==="pilot")redirect(seats??(plans+"&"+intent.query+"#plans"))
    if(!current&&intent.extra&&isPilotUser(user.email))redirect(plans+"&"+intent.query+"#pilot")
  }
  const diff=current&&chosen?upgradeAmount(current,chosen,readAt):null
  const approved=current&&order?.id===current.id&&args.result==="1"
  const failed=order&&["declined","expired","reversed"].includes(order.state)
  if(!open&&!approved&&current&&!diff&&!(failed&&result))redirect(seats??plans)
  // A provider callback or unfinished order is authoritative even if the
  // visitor opened another quote. Never take its amount or slots from the URL.
  const saved=order&&contractSelection(open||approved?order:current,order.plan,order.period,order.manager_extra??0)
  const q=open||result?saved:chosen??saved??selection("solo","month")
  if(!q)redirect(plans)
  const pending=open?.state==="processing",resume=open?.state==="created"
  const canRenew=await orders().renewalReady()
  const amount=open?.amount??diff??q.amount
  const adding=q.extra>0&&current?.access_plan==="studio"
  const backToPlans=plans+"&plan="+q.plan+"&period="+q.period+(q.extra?"&extra="+q.extra:"")+(adding?"#manager-seats":"#plans")
  const title=approved?"გადახდა დადასტურდა":pending?"ველოდებით დასტურს":resume?"გადახდა არ დასრულებულა":adding?"ბრენდის დამატება":current?"ტარიფის გაზრდა":"ბარათით გადახდა"
  return <Shell name={user.name}>
    <p className="test-badge">ანგარიში დადასტურებულია · გადახდა სატესტოა</p>
    <h1>{title}</h1>
    {args.issue==="limit"?<p role="alert">ერთ საათში დასაშვებია ხუთი სატესტო შეკვეთა. სცადე მოგვიანებით.</p>:
      args.issue==="gateway"?<p role="alert">Flitt-თან დაკავშირება ვერ მოხერხდა. სცადე ხელახლა.</p>:
      order?.demo_refund_at?<p>წინა გამოწერა გაუქმებულია. თანხა არ ჩამოგჭრია.</p>:failed?<p role="alert">{order.state==="declined"?"გადახდა უარყოფილია.":"წინა შეკვეთა გაუქმდა ან ვადა გაუვიდა."} შეგიძლია ხელახლა სცადო.</p>:null}
    <div className="order-plan"><div><strong>{q.name}</strong><small>{q.brands}</small></div>
      <div><strong>{q.price.toLocaleString("fr-FR")} ₾</strong><small>{q.period==="year"?"წელიწადში":"თვეში"}</small></div></div>
    {q.extra>0&&<p>Manager · {q.extra} დამატებითი ადგილი · სულ {q.credits} კრედიტი თვეში.</p>}
    {!(failed&&current&&args.result==="1")&&<SiteBenefit period={q.period} checkoutPlan={q.plan}/>}
    {approved?<><p>თანხა არ ჩამოგეჭრა. არჩეული ტარიფი უკვე მოქმედებს შენს სამუშაო სივრცეში.</p>
      {current.save_card&&!current.token_box&&<p role="alert">ავტომატური განახლება ვერ ჩაირთო. შენს გადახდას ერთჯერადად ვთვლით.</p>}
      {q.extra>0||current.replaces?<Link className="auth-primary" prefetch={false} href="/cabinet?tab=brand&add=1#profile">ბრენდის დამატება →</Link>:
        <Link className="auth-primary" href="/cabinet">სამუშაო სივრცეში შესვლა →</Link>}</>:
    failed&&current&&args.result==="1"?<><p>მოქმედი ტარიფი უცვლელია.</p><Link href="/cabinet?tab=subscription" className="auth-primary">გამოწერის მართვა →</Link></>:
    pending?<><p>Flitt-ის პასუხს ვამოწმებთ. ახალი შეკვეთა არ შეიქმნება.</p><CheckStatus/></>:
    <>
      {current&&<p>დღეს დარჩენილი დღეებისთვის გადასახდელია <b>{(amount/100).toFixed(2)} ₾</b>. მიმდინარე პერიოდი მთავრდება {current.cycle_end.toLocaleDateString("ka-GE",{day:"numeric",month:"long",year:"numeric",timeZone:"Asia/Tbilisi"})}. შემდეგი {q.period==="year"?"წლის":"თვის"} საფასური იქნება <b>{q.price} ₾</b>. {current.next_plan&&"დაგეგმილი ცვლილება გაუქმდება."}</p>}
      {resume?<p>შეგიძლია გააგრძელო იგივე შეკვეთა.</p>:<a className="auth-text-button" href={backToPlans}>ტარიფის შეცვლა</a>}
      <div className="test-card"><div><strong>სატესტო Visa</strong><CopyTestCard/></div>
        <b>4444 5555 1111 6666</b><div><span>ვადა 12/30</span><span>CVV 123</span></div></div>
      <p>გამოიყენე მხოლოდ ზემოთ მითითებული სატესტო ბარათი. პირადი ბარათის მონაცემები არ შეიყვანო.</p>
      <p className="auth-helper">პირველი რეალური გამოწერისას მოქმედებს <a href="/refunds">თანხის დაბრუნების 30-დღიანი გარანტია</a>. სატესტო გადახდა ამ ვადას არ იწყებს.</p>
      <form method="post" action="/sandbox/pay">
        <input type="hidden" name="plan" value={q.plan}/><input type="hidden" name="period" value={q.period}/>
        {q.extra>0&&<input type="hidden" name="extra" value={q.extra}/>}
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
