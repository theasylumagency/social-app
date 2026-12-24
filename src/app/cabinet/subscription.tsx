import Link from "next/link"
import { PlanLink } from "../measurement"
import { SUBSCRIPTION_PLANS } from "../../application/subscriptions/policy"
import { selection, upgradeAmount, type Membership, type Order, type Choice } from "../../lib/billing/orders"
import { SiteBenefit } from "./site-benefit"

export const GUARANTEE_USED="ამ ბრენდზე 30-დღიანი გარანტია უკვე გამოყენებულია, ამიტომ ახალ გამოწერაზე აღარ ვრცელდება. თუ ბიზნესს ახალი მფლობელი ჰყავს, მოგვწერე hello@unda.pro."
const when=(d:Date)=>d.toLocaleDateString("ka-GE",{day:"numeric",month:"long",year:"numeric",timeZone:"Asia/Tbilisi"})
const fee=(period:string)=>period==="month"?"თვეში":"წელიწადში"
export const manage="/cabinet?tab=subscription"
export const checkout=(p:Choice)=>"/sandbox?plan="+p.plan+"&period="+p.period
function Change({order,action,label,choice}:{order:Order;action:string;label:string;choice?:Choice}){
  return <form method="post" action="/sandbox/manage">
    <input type="hidden" name="id" value={order.id}/><input type="hidden" name="action" value={action}/>
    {choice&&<><input type="hidden" name="plan" value={choice.plan}/><input type="hidden" name="period" value={choice.period}/></>}
    <button className="cab-button">{label}</button>
  </form>
}
type Props={readAt:number;current:Membership|null;pending:Order|null;last:Order|null;first:Order|null;count:number;hasStudy?:boolean;canStartStudy?:boolean;guaranteeUsed?:boolean;
  pick:ReturnType<typeof selection>;query:{period?:string;issue?:string;saved?:string}}
export function Subscription({readAt,current:m,pending,last,first,count,pick,query,hasStudy=false,canStartStudy=false,guaranteeUsed=false}:Props){
  const period=["month","year"].includes(query.period??"")?query.period!:m?.access_period??"month"
  const legacy=m?.merchant_id==="1549901"
  const canRenew=legacy||!!m?.token_box
  const refundPending=!!m?.refund_requested_at&&!m?.demo_refund_at
  const active=m&&selection(m.access_plan,m.access_period)
  const next=m&&selection(m.next_plan,m.next_period)
  const deadline=first?.checked_at?new Date(first.checked_at.getTime()+30*86400000):null
  // Free never creates a checkout or replaces a paid contract. Expired subscribers
  // retain their original management flow and access to any previously saved work.
  const compareFree=!m&&!first&&!pending&&(hasStudy||canStartStudy)
  return <>
    <div><span className="cab-tag">UNDA Social</span><h1>{compareFree&&!hasStudy?"აირჩიე ტარიფი":"გამოწერის მართვა"}</h1>
      <p>{compareFree
        ? hasStudy?"ფასიან ტარიფზე გადასვლისას იმავე ბრენდზე გავაგრძელებთ მუშაობას."
          :"უფასოდ მიიღებ ერთი ბრენდის კვლევას, სტრატეგიას და ერთ მზა პოსტს. კვირის გეგმა და დანარჩენი პოსტები ფასიან ტარიფებში შედის."
        :"გადახდა სატესტოა. თანხა არ ჩამოგეჭრება. ტარიფის ცვლილება შენს სამუშაო სივრცეზე აისახება."}</p></div>
    {query.issue==="stale"&&<p role="alert" className="cab-alert">ცვლილება ვერ შესრულდა. შეამოწმე მიმდინარე ტარიფი და შეკვეთის სტატუსი.</p>}
    {query.saved==="1"&&<p role="status" className="cab-notice">გამოწერა განახლდა. შენახული მონაცემები შენთან რჩება.</p>}
    {refundPending&&<p role="status" className="cab-notice">დაბრუნების მოთხოვნა მიღებულია. განახლება შეჩერდა. ველოდებით Flitt-ის დასტურს.</p>}
    {!m&&first?.demo_refund_at&&<p className="cab-notice">{first.merchant_id==="1549901"?"ძველი სატესტო გამოწერის გაუქმება დასრულდა.":"Flitt-მა პირველი სატესტო გადახდის დაბრუნება დაადასტურა."} შენახული მონაცემები შენთან რჩება.</p>}
    {!m&&last?.demo_expired_at&&<p className="cab-notice">გამოწერის ვადა დასრულდა.</p>}
    {m&&active?<section className="cab-focus">
      <span>მიმდინარე ტარიფი · {active.brands}</span>
      <h2>{active.name} · {active.price} ₾ {fee(active.period)}</h2>
      <p>{m.demo_renew?"შემდეგი განახლება":"წვდომის ბოლო დღე"} · {when(m.cycle_end)}</p>
      {next&&<p>შემდეგი პერიოდიდან იმოქმედებს <b>{next.name} · {next.price} ₾ {fee(next.period)}</b></p>}
      <div className="cab-actions"><a className="cab-button" href="#plans">ტარიფის შეცვლა ↓</a>
        {active.plan==="solo"&&active.period==="year"&&!refundPending&&<Link prefetch={false} href={count?"/cabinet?tab=connections#website":"/cabinet?tab=brand#profile"}>
          {count?"ვებსაიტი და ანალიტიკა →":"ვებსაიტის მოსათხოვად დაამატე ბრენდი →"}
        </Link>}
        {!pending&&next&&<Change order={m} action="undo" label="დაგეგმილი ცვლილების გაუქმება"/>}</div>
    </section>:!compareFree&&<section className="cab-panel"><span className="cab-tag">მიმდინარე ტარიფი</span><h2>უფასო ანგარიში</h2><p>პირადი კაბინეტი და შენახული კვლევები გამოწერის გარეშეც შენთან რჩება.</p></section>}
    {pending&&<section className="cab-panel"><h2>დაუსრულებელი გადახდა</h2>
      <p>{selection(pending.plan,pending.period)?.name} · {pending.amount/100} ₾. ახალი შეკვეთის შექმნამდე ვამოწმებთ წინა გადახდას.</p>
      <Link className="cab-button" href="/sandbox?result=1" prefetch={false}>გადახდის ნახვა →</Link></section>}
    <section id="plans">
      <div className="plan-heading"><h2>{compareFree?"გამოწერის პერიოდი":"ტარიფები"}</h2><nav aria-label="გადახდის პერიოდი">
        {(["month","year"] as const).map(t=><Link key={t} aria-current={t===period?"true":undefined} href={manage+"&period="+t+"#plans"}>{t==="month"?"თვიური":"წლიური"}</Link>)}
      </nav></div>
      {guaranteeUsed&&!first&&<p className="cab-notice" role="note">{GUARANTEE_USED}</p>}
      <p className="cab-help">{period==="year"?"წლიური ტარიფით 12 თვეს 10 თვის ფასად იღებ.":"ფასი მითითებულია ერთი თვისთვის."}{compareFree&&" უფასო ტარიფს ვადა არ აქვს."}</p>
      {!compareFree&&<SiteBenefit period={period}/>}
      <div className={compareFree?"plan-options plan-choice":"plan-options"}>
        {compareFree&&<article data-plan="free" className={"cab-panel"+(hasStudy?" is-selected":"")}>
          <h3>უფასო</h3><span>1 ბრენდი</span>
          <div><strong>0 ₾</strong><p className="cab-help">{hasStudy?"მიმდინარე ტარიფი":"ბარათის გარეშე"}</p></div>
          <p className="cab-help">{hasStudy?"ერთი ბრენდის კვლევა და სტრატეგია შენს კაბინეტში რჩება.":"ერთი კვლევა, სტრატეგია და ერთი მზა პოსტი."}</p>
          {hasStudy?<Link className="cab-button" href="/research" prefetch={false}>ჩემი კვლევა →</Link>:
            <PlanLink href="/research" plan="free">დაიწყე უფასოდ →</PlanLink>}
        </article>}
        {Object.entries(SUBSCRIPTION_PLANS).map(([plan,details])=>{
        const q=selection(plan,period)!
        const same=active?.plan===plan&&active.period===period
        const scheduled=next?.plan===plan&&next.period===period
        const higher=active&&details.monthlyPriceGel>selection(active.plan,"month")!.price
        const diff=m?upgradeAmount(m,q,readAt):null
        return <article key={plan} data-plan={plan} className={"cab-panel"+(same||(!m&&pick?.plan===plan)?" is-selected":"")}>
          <h3>{q.name}</h3><span>{q.brands}</span><div><strong>{q.price} ₾</strong><p className="cab-help">{fee(period)}</p></div>
          {compareFree&&<p className="cab-help">სტრატეგია, ყოველკვირეული გეგმა, პოსტები და ანალიტიკა.</p>}
          {period==="year"&&<p className="cab-help">{plan==="solo"?"საინფორმაციო საიტი და ჰოსტინგი შედის ფასში.":"ვებსაიტის შექმნა ცალკე შეთანხმებით."}</p>}
          {refundPending?<span>დაბრუნება მიმდინარეობს</span>:same?<b className="cab-tag">მიმდინარე ტარიფი</b>:scheduled?<b className="cab-tag">დაგეგმილია</b>:pending?<span>გადახდა მიმდინარეობს</span>:
            count>details.brandLimit?<p className="cab-help">აქტიურია {count} ბრენდი. ჯერ გადაიტანე ზედმეტი ბრენდები <Link href="/cabinet?tab=brand">არქივში</Link>.</p>:
            !m?<PlanLink href={checkout(q)} plan={plan} label={q.name+" · "+q.price+" ₾ "+fee(period)+" · არჩევა"}>არჩევა →</PlanLink>:higher?
              diff?<><p className="cab-help">დარჩენილი პერიოდის სხვაობა <b>{(diff/100).toFixed(2)} ₾</b></p><PlanLink href={checkout(q)} plan={plan}>გაზრდა →</PlanLink></>:
              <p className="cab-help">{m.access_period!==period?"ჯერ გაზარდე ტარიფი მიმდინარე პერიოდით, შემდეგ შეცვალე პერიოდი.":"გაზრდა შესაძლებელი იქნება განახლების შემდეგ."}</p>:
              !canRenew?<p>შემდეგი პერიოდისთვის ტარიფის არჩევა ამ პაკეტის ვადის გასვლისთანავე შეგიძლია.</p>:
              <details><summary>{plan===m.access_plan?"პერიოდის შეცვლა":"შემცირება"}</summary>
                <p className="cab-help">{when(m.cycle_end)}-დან ჩაირთვება {q.name} · {q.price} ₾ {fee(period)}. ჩაირთვება ავტომატური განახლებაც. თანხა არ ჩამოგეჭრება.</p>
                <Change order={m} action="schedule" label="დაგეგმვა" choice={q}/></details>}
        </article>
      })}</div>
      {compareFree&&<><p className="cab-help">ფასიანი ტარიფების გადახდა ამჟამად სატესტოა. თანხა არ ჩამოგეჭრება.</p>
        <SiteBenefit period={period}/></>}
      {m&&<p className="cab-help plan-foot">გაზარდე ტარიფი გადახდის დადასტურებისთანავე. შემცირება და პერიოდის შეცვლა შემდეგი განახლებიდან იმოქმედებს. ბრენდები და მათი მონაცემები შენარჩუნდება.</p>}
    </section>
    {m&&!pending&&!refundPending&&<section className="cab-panel"><h2>ავტომატური განახლება</h2>
      {legacy&&<p>წინა სატესტო მერჩანტის შეკვეთაზე განახლება სიმულაციაა.</p>}
      {!canRenew?<p>გადახდა ერთჯერადია. ვადის გასვლის შემდეგ შეგიძლია ხელახლა აირჩიო ტარიფი.</p>:<>
      <p>{m.demo_renew?"ჩართულია. გამორთვისას დაგეგმილი ცვლილებაც გაუქმდება.":"გამორთულია. ვადის გასვლისას ფასიანი ფუნქციები შეჩერდება."} სატესტო ბარათიდან თანხა არ ჩამოიჭრება.</p>
      <Change order={m} action={m.demo_renew?"stop":"renew"} label={m.demo_renew?"განახლების გამორთვა":"განახლების ჩართვა"}/></>}</section>}
    {!compareFree&&<section className="cab-panel"><h2>გაუქმება და თანხის დაბრუნება</h2>
      <p>{guaranteeUsed?GUARANTEE_USED:"პირველი რეალური გადახდიდან 30 დღის განმავლობაში შეგიძლია მოითხოვო გამოწერის საფასურის დაბრუნება. გარანტია ერთ ბრენდზე ერთხელ მოქმედებს. სატესტო გადახდა ამ ვადას არ იწყებს."}</p>
      {!guaranteeUsed&&m&&!pending&&!refundPending&&first&&deadline&&!first.demo_refund_at&&deadline.getTime()>=readAt&&m.cycle_start.getTime()===first.cycle_start?.getTime()&&
        <details><summary>გამოწერის გაუქმება და თანხის დაბრუნება</summary>
          <p>განახლება შეჩერდება. დაბრუნების დადასტურების შემდეგ პაკეტის მოქმედება დასრულდება. შენახული მონაცემები დაგრჩება. ოპერაცია სატესტოა.</p>
          <Change order={first} action="refund" label="გაუქმების დადასტურება"/>
        </details>}
      <Link href="/refunds">დაბრუნების წესები →</Link>
    </section>}
  </>
}
