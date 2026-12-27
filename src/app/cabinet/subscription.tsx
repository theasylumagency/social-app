import Link from "next/link"
import { CreditGuide, creditPrice, postFrequency } from "../credit-guide"
import { PlanLink } from "../measurement"
import { SUBSCRIPTION_PLANS, MANAGER_EXTRA_MONTHLY_GEL, MANAGER_EXTRA_ANNUAL_GEL, MANAGER_EXTRA_CREDITS } from "../../application/subscriptions/catalog.mjs"
import { BrandSlots } from "./brand-slots"
import { ManagerSeats } from "./manager-seats"
import { selection, capacity, nextExtra, personal, contractSelection, pilotAnnualQuote, tbilisiDayKey, upgradeAmount, type Membership, type Order, type Choice } from "../../lib/billing/orders"
import { SiteBenefit } from "./site-benefit"

const when=(d:Date)=>d.toLocaleDateString("ka-GE",{day:"numeric",month:"long",year:"numeric",timeZone:"Asia/Tbilisi"})
const fee=(period:string)=>period==="month"?"თვეში":"წელიწადში"
export const manage="/cabinet?tab=subscription"
export const checkout=(p:Choice)=>"/sandbox?plan="+p.plan+"&period="+p.period+(p.extra?"&extra="+p.extra:"")
function Change({order,action,label,choice}:{order:Order;action:string;label:string;choice?:Choice}){
  return <form method="post" action="/sandbox/manage">
    <input type="hidden" name="id" value={order.id}/><input type="hidden" name="action" value={action}/>
    {choice&&<><input type="hidden" name="plan" value={choice.plan}/><input type="hidden" name="period" value={choice.period}/><input type="hidden" name="extra" value={choice.extra??0}/></>}
    <button className="cab-button">{label}</button>
  </form>
}
const money=(value:number)=>(value/100).toFixed(2)+" ₾"
function AnnualPilot({m,actor,quote,open}:{m:Membership;actor:string;quote:NonNullable<ReturnType<typeof pilotAnnualQuote>>;open:boolean}){
  return <details className="vc-annual" id="annual" open={open}>
    <summary>წლიურზე გადასვლა დღესვე</summary>
    <form method="post" action="/sandbox/manage" className="vc-stack">
      <input type="hidden" name="action" value="pilot-year"/>
      <input type="hidden" name="id" value={m.id}/>
      <input type="hidden" name="actor" value={actor}/>
      <input type="hidden" name="plan" value={m.access_plan}/>
      <input type="hidden" name="start" value={m.cycle_start.toISOString()}/>
      <input type="hidden" name="end" value={m.cycle_end.toISOString()}/>
      <input type="hidden" name="through" value={tbilisiDayKey(quote.finish)}/>
      <input type="hidden" name="amount" value={quote.amount}/>
      <div className="vc-stack">
        <div className="vc-row"><span>12 თვე 10 თვის ფასად</span><strong>{money(quote.annual)}</strong></div>
        <div className="vc-row"><span>გამოუყენებელი {quote.remaining} დღე {quote.days} დღიდან</span><strong className="vc-plus">−{money(quote.credit)}</strong></div>
        <div className="vc-row"><b>სატესტო ჯამი</b><strong>{money(quote.amount)}</strong></div>
      </div>
      <small>დარჩენილ არასრულ დღეს სრულად გითვლით. პილოტში თანხა არ ჩამოგეჭრება.</small>
      <p>წლიური გამოწერა დაიწყება დადასტურებისთანავე და იმოქმედებს {when(quote.finish)}-მდე. კრედიტების ნაშთი შენარჩუნდება. შემდეგ კვოტას ერთი თვის შემდეგ მიიღებ.</p>
      {m.demo_renew&&<small>თვიური განახლება შეწყდება. წლიური განახლება სურვილისამებრ შეგიძლია ჩართო.</small>}
      <label className="vc-check"><input type="checkbox" name="renew" value="yes"/> მსურს ავტომატური წლიური განახლება · {money(quote.annual)} · სატესტო</label>
      <div><button className="cab-button" name="confirm" value="year">წლიურზე გადასვლის დადასტურება</button></div>
    </form>
  </details>
}
type Props={pilotActor?:string;readAt:number;current:Membership|null;pending:Order|null;last:Order|null;first:Order|null;count:number;hasStudy?:boolean;canStartStudy?:boolean;
  pick:ReturnType<typeof selection>;query:{slots?:string;period?:string;issue?:string;saved?:string}}
export function Subscription({pilotActor="",readAt,current:m,pending,last,first,count,pick,query,hasStudy=false,canStartStudy=false}:Props){
  const period=query.period==="year"||query.period==="month"?query.period:m?.access_period??"month"
  const legacy=m?.merchant_id==="1549901"
  const pilot=m?.merchant_id==="pilot"
  const canRenew=pilot||legacy||!!m?.token_box
  const refundPending=!!m?.refund_requested_at&&!m?.demo_refund_at
  const active=m&&contractSelection(m,m.access_plan,m.access_period)
  const next=m&&contractSelection(m,m.next_plan,m.next_period,nextExtra(m))
  const annual=pilotActor&&m&&!pending?pilotAnnualQuote(m,readAt):null
  const manager=m?.access_plan==="studio"&&!personal(m)
  const requested=typeof query.slots==="string"&&/^(?:[3-9]|10)$/.test(query.slots)?Number(query.slots):
    pick?.plan==="studio"&&pick.extra?3+pick.extra:0
  const extra=manager?m.manager_extra??0:pick?pick.extra:Math.max(0,Math.min(count-3,6))
  const selected=selection("studio",period,extra)??selection("studio","month",0)!
  const preserve=extra?"&plan=studio&extra="+extra:""
  const deadline=first?.checked_at?new Date(first.checked_at.getTime()+30*86400000):null
  // Free never creates a checkout or replaces a paid contract. Expired subscribers
  // retain their original management flow and access to any previously saved work.
  const compareFree=!m&&!first&&!pending&&(hasStudy||canStartStudy)
  return <>
    <div><span className="cab-tag">UNDA Social</span><h1>{compareFree&&!hasStudy?"აირჩიე ტარიფი":"გამოწერის მართვა"}</h1>
      <p>{compareFree
        ? hasStudy?"ფასიან ტარიფზე გადასვლისას იმავე ბრენდზე გავაგრძელებთ მუშაობას."
          :"უფასოდ მიიღებ ერთი ბრენდის კვლევას, სტრატეგიას და ერთი პოსტის ტექსტს ვიზუალის იდეით. კვირის გეგმა და დანარჩენი პოსტები ფასიან ტარიფებში შედის."
        :"Flitt-ის სატესტო ბარათით თანხა არ ჩამოგეჭრება. ტარიფის ცვლილება შენს სამუშაო სივრცეზე აისახება."}</p></div>
    {query.issue==="stale"&&<p role="alert" className="cab-alert">ცვლილება ვერ შესრულდა. შეამოწმე მიმდინარე ტარიფი და შეკვეთის სტატუსი.</p>}
    {m&&query.saved==="slots"&&<p role="status" className="cab-notice">ადგილები დაემატა.</p>}
    {query.saved==="reduced"&&next&&<p role="status" className="cab-notice">შემცირება დაგეგმილია. მიმდინარე პერიოდის საფასური უცვლელია.</p>}
    {query.saved==="year"&&pilot&&active?.period==="year"&&<p role="status" className="cab-notice">წლიური გამოწერა ჩაირთო. დარჩენილი დღეების ღირებულება ჩაგეთვალა. ბარათიდან თანხა არ ჩამოგჭრია.</p>}
    {query.saved==="1"&&<p role="status" className="cab-notice">გამოწერა განახლდა. შენახული მონაცემები შენთან რჩება.</p>}
    {refundPending&&<p role="status" className="cab-notice">დაბრუნების მოთხოვნა მიღებულია. განახლება შეჩერდა. ველოდებით Flitt-ის დასტურს.</p>}
    {!m&&first?.demo_refund_at&&<p className="cab-notice">{first.merchant_id==="pilot"?"პილოტის სატესტო გამოწერა გაუქმდა.":first.merchant_id==="1549901"?"ძველი სატესტო გამოწერის გაუქმება დასრულდა.":"Flitt-მა პირველი სატესტო გადახდის დაბრუნება დაადასტურა."} შენახული მონაცემები შენთან რჩება.</p>}
    {!m&&last?.demo_expired_at&&<p className="cab-notice">გამოწერის ვადა დასრულდა.</p>}
    {pilotActor&&!m&&!pending&&<section className="cab-panel vc-stack" id="pilot">
      <span className="cab-tag">შიდა პილოტი · ბარათის გარეშე</span>
      <h2>სატესტო გამოწერა</h2>
      <p>ბარათიდან თანხა არ ჩამოგეჭრება. ვიზუალის შექმნისას UNDA რეალურად იხდის OpenAI-ის საფასურს.</p>
      <nav aria-label="სატესტო გამოწერის პერიოდი" className="cab-actions">
        <Link aria-current={period==="month"?"true":undefined} href={manage+"&period=month"+preserve+"#pilot"}>თვიური</Link>
        <Link aria-current={period==="year"?"true":undefined} href={manage+"&period=year"+preserve+"#pilot"}>წლიური · 12 თვე 10 თვის ფასად</Link>
      </nav>
      <form className="vc-stack" method="post" action="/sandbox/manage">
        <input type="hidden" name="action" value="pilot"/><input type="hidden" name="actor" value={pilotActor}/>
        <input type="hidden" name="period" value={period}/>
        {extra>0?<><input type="hidden" name="plan" value="studio"/><input type="hidden" name="extra" value={extra}/>
          <p>Manager · {selected.brands} · {selected.price} ₾ {fee(period)} · {selected.credits} კრედიტი თვეში</p>
          <Link href="#plans">ბრენდების რაოდენობის შეცვლა</Link></>:<label>სატესტო ტარიფი · {period==="year"?"წლიური":"თვიური"}
          <select className="vc-pilot" name="plan" defaultValue={pick?.plan??"studio"}>{Object.entries(SUBSCRIPTION_PLANS).map(([plan,d])=>
            <option key={plan} value={plan} disabled={d.brandLimit<count}>{d.name} · {selection(plan,period)!.price} ₾ · {d.visualCredits} კრედიტი თვეში</option>)}</select></label>}
        <label className="vc-check"><input type="checkbox" name="renew" value="yes"/>ავტომატური განახლება იმავე პირობებით · სატესტო</label>
        <div><button className="cab-button" name="confirm" value="pilot">სატესტო გამოწერის ჩართვა</button></div>
      </form>
      <small>პერიოდის შეცვლა ქვემოთ შეგიძლია. ეს არჩევანი მხოლოდ შენს სამუშაო სივრცეს ეხება.</small>
    </section>}
    {m&&active&&<BrandSlots membership={m} count={count} tab="subscription"/>}
    {m&&active?<section className="cab-focus">
      <span>{pilot?"პილოტი · ბარათის გარეშე":"მიმდინარე ტარიფი"} · {active.brands}</span>
      <h2>{active.name} · {active.price} ₾ {fee(active.period)}</h2>
      <p>{active.credits} კრედიტი თვეში · <Link href="/cabinet?tab=usage" prefetch={false}>გამოყენება და შეძენა →</Link></p>
      <p>{m.demo_renew?"შემდეგი განახლება":"წვდომის ბოლო დღე"} · {when(m.cycle_end)}</p>
      {next&&!manager&&<p>შემდეგი პერიოდიდან იმოქმედებს <b>{next.name} · {next.price} ₾ {fee(next.period)}</b></p>}
      {annual&&<AnnualPilot m={m} actor={pilotActor} quote={annual} open={period==="year"}/>}
      {pilot&&active.period==="month"&&next&&<p className="cab-help">წლიურზე დღესვე გადასასვლელად ჯერ გააუქმე დაგეგმილი ცვლილება.</p>}
      <div className="cab-actions"><a className="cab-button" href="#plans">ტარიფის შეცვლა ↓</a>
        {active.plan==="solo"&&active.period==="year"&&!refundPending&&<Link prefetch={false} href={count?"/cabinet?tab=connections#website":"/cabinet?tab=brand#profile"}>
          {count?"ვებსაიტი და ანალიტიკა →":"ვებსაიტის მოსათხოვად დაამატე ბრენდი →"}
        </Link>}
        {!pending&&next&&!manager&&<Change order={m} action="undo" label="დაგეგმილი ცვლილების გაუქმება"/>}</div>
    </section>:!compareFree&&<section className="cab-panel"><span className="cab-tag">მიმდინარე ტარიფი</span><h2>უფასო ანგარიში</h2><p>პირადი კაბინეტი და შენახული კვლევები გამოწერის გარეშეც შენთან რჩება.</p></section>}
    {m&&manager&&!pending&&!refundPending&&<ManagerSeats m={m} count={count} readAt={readAt} actor={pilotActor} requested={requested}/>}
    {pending&&<section id="manager-seats" className="cab-panel"><h2>დაუსრულებელი გადახდა</h2>
      <p>{selection(pending.plan,pending.period)?.name} · {pending.amount/100} ₾. ახალი შეკვეთის შექმნამდე ვამოწმებთ წინა გადახდას.</p>
      <Link className="cab-button" href="/sandbox?result=1" prefetch={false}>გადახდის ნახვა →</Link></section>}
    <section id="plans">
      <div className="plan-heading"><h2>{compareFree?"გამოწერის პერიოდი":"ტარიფები"}</h2><nav aria-label="გადახდის პერიოდი">
        {(["month","year"] as const).map(t=><Link key={t} aria-current={t===period?"true":undefined} href={manage+"&period="+t+preserve+"#plans"}>{t==="month"?"თვიური":"წლიური"}</Link>)}
      </nav></div>
      <p className="cab-help">{period==="year"?"წლიური ტარიფით 12 თვეს 10 თვის ფასად იღებ.":"ფასი მითითებულია ერთი თვისთვის."}{compareFree&&" უფასო ტარიფს ვადა არ აქვს."}</p>
      <p className="cab-help">{postFrequency} პოსტის ტექსტის მომზადებაზე კრედიტები არ იხარჯება.</p>
      <p className="cab-help"><CreditGuide/></p>
      <p className="cab-help">კრედიტები ყველა ბრენდისთვის საერთოა. პაკეტის კრედიტები ყოველთვიურად ახლდება და არ გროვდება. ცალკე შეძენილი კრედიტები ინახება. დამატებითი კრედიტის სატესტო ფასი — {creditPrice}. <Link href="/cabinet?tab=usage" prefetch={false}>გამოყენება →</Link></p>
      {!manager&&<p className="cab-help">Manager მოიცავს 3 ბრენდს. 4–9 ბრენდისთვის ყოველი დამატებითი ადგილი ღირს {MANAGER_EXTRA_MONTHLY_GEL} ₾ თვეში ან {MANAGER_EXTRA_ANNUAL_GEL} ₾ წელიწადში. ყოველ დამატებით ადგილზე თვეში {MANAGER_EXTRA_CREDITS} კრედიტს მიიღებ.</p>}
      {!compareFree&&<SiteBenefit period={period}/>}
      <div className={compareFree?"plan-options plan-choice":"plan-options"}>
        {compareFree&&<article data-plan="free" className={"cab-panel"+(hasStudy?" is-selected":"")}>
          <h3>უფასო</h3><span>1 ბრენდი</span>
          <div><strong>0 ₾</strong><p className="cab-help">{hasStudy?"მიმდინარე ტარიფი":"ბარათის გარეშე"}</p></div>
          <p className="cab-help">{hasStudy?"ერთი ბრენდის კვლევა და სტრატეგია შენს კაბინეტში რჩება.":"ერთი კვლევა, სტრატეგია და ერთი პოსტის ტექსტი ვიზუალის იდეით."}</p>
          {hasStudy?<Link className="cab-button" href="/research" prefetch={false}>ჩემი კვლევა →</Link>:
            <PlanLink href="/research" plan="free">დაიწყე უფასოდ →</PlanLink>}
        </article>}
        {Object.entries(SUBSCRIPTION_PLANS).map(([plan,details])=>{
        const q=contractSelection(m,plan,period,plan==="studio"?extra:0)!
        const same=active?.plan===plan&&active.period===period
        const scheduled=next?.plan===plan&&next.period===period
        const higher=active&&details.brandLimit>SUBSCRIPTION_PLANS[active.plan as keyof typeof SUBSCRIPTION_PLANS].brandLimit
        const diff=m?upgradeAmount(m,q,readAt):null
        return <article key={plan} data-plan={plan} className={"cab-panel"+(same||(!m&&pick?.plan===plan)?" is-selected":"")}>
          <h3>{q.name}</h3><span>{q.brands}</span><div><strong>{q.price} ₾</strong><p className="cab-help">{fee(period)}</p></div>
          <p className="cab-help"><strong>{q.credits}</strong> კრედიტი თვეში</p>
          {plan==="studio"&&!manager&&<form action="/cabinet#plans" method="get" className="vc-stack">
            <input type="hidden" name="tab" value="subscription"/><input type="hidden" name="plan" value="studio"/><input type="hidden" name="period" value={period}/>
            <label>ბრენდების რაოდენობა<select key={extra} name="extra" className="vc-pilot" defaultValue={String(extra)}>
              {Array.from({length:7},(_,i)=><option key={i} value={i} disabled={3+i<count}>{i===0?"3-მდე":3+i} · {selection("studio",period,i)!.price} ₾</option>)}
            </select></label><button className="cab-button">ფასის ნახვა</button>
          </form>}
          {compareFree&&<p className="cab-help">სტრატეგია, ყოველკვირეული გეგმა, პოსტები და ანალიტიკა.</p>}
          {period==="year"&&<p className="cab-help">{plan==="solo"?"საინფორმაციო საიტი და ჰოსტინგი შედის ფასში.":"ვებსაიტის შექმნა ცალკე შეთანხმებით."}</p>}
          {refundPending?<span>დაბრუნება მიმდინარეობს</span>:same?<b className="cab-tag">მიმდინარე ტარიფი</b>:scheduled?<b className="cab-tag">დაგეგმილია</b>:pending?<span>გადახდა მიმდინარეობს</span>:
            manager&&next?<Link href="#manager-seats">დაგეგმილი ცვლილება</Link>:
            count>capacity(plan,q.extra)?<p className="cab-help">აქტიურია {count} ბრენდი. ჯერ გადაიტანე ზედმეტი ბრენდები <Link href="/cabinet?tab=brand">არქივში</Link>.</p>:
            annual&&active?.plan===plan&&period==="year"?<Link className="cab-button" href={manage+"&period=year#annual"}>დღესვე გადასვლა · {money(annual.amount)} →</Link>:
            !m&&pilotActor?<Link className="cab-button" href={manage+"&plan="+q.plan+"&period="+period+(q.extra?"&extra="+q.extra:"")+"#pilot"}>პილოტში არჩევა →</Link>:
            !m?<PlanLink href={checkout(q)} plan={plan} label={q.name+" · "+q.price+" ₾ "+fee(period)+" · არჩევა"}>არჩევა →</PlanLink>:higher&&!pilot?
              diff?<><p className="cab-help">დარჩენილი პერიოდის სხვაობა <b>{(diff/100).toFixed(2)} ₾</b></p><PlanLink href={checkout(q)} plan={plan}>გაზრდა →</PlanLink></>:
              <p className="cab-help">{m.access_period!==period?"ჯერ გაზარდე ტარიფი მიმდინარე პერიოდით, შემდეგ შეცვალე პერიოდი.":"გაზრდა შესაძლებელი იქნება განახლების შემდეგ."}</p>:
              !canRenew?<p>შემდეგი პერიოდისთვის ტარიფის არჩევა ამ პაკეტის ვადის გასვლისთანავე შეგიძლია.</p>:
              <details><summary>{plan===m.access_plan?"პერიოდის შეცვლა":higher?"გაზრდა":"შემცირება"}</summary>
                <p className="cab-help">{when(m.cycle_end)}-დან ჩაირთვება {q.name} · {q.price} ₾ {fee(period)}. ჩაირთვება ავტომატური განახლებაც. თანხა არ ჩამოგეჭრება.</p>
                <Change order={m} action="schedule" label="დაგეგმვა" choice={q}/></details>}
        </article>
      })}</div>
      {compareFree&&<><p className="cab-help">Flitt-ის სატესტო ბარათით თანხა არ ჩამოგეჭრება. პერსონალური შეთავაზების საფასურს საქართველოს ბანკის გვერდზე ერთჯერადად იხდი.</p>
        <SiteBenefit period={period}/></>}
      {m&&pilot&&<p className="cab-help plan-foot">თვიურიდან იმავე ტარიფის წლიურ გამოწერაზე გადასვლა შეგიძლია დღესვე. დამატებითი ადგილები დადასტურებისთანავე ჩაირთვება. დაგეგმილი შემცირება მომდევნო პერიოდიდან იმოქმედებს.</p>}
      {m&&!pilot&&<p className="cab-help plan-foot">გაზარდე ტარიფი გადახდის დადასტურებისთანავე. შემცირება და პერიოდის შეცვლა შემდეგი განახლებიდან იმოქმედებს. ბრენდები და მათი მონაცემები შენარჩუნდება.</p>}
    </section>
    {m&&!pending&&!refundPending&&<section className="cab-panel"><h2>ავტომატური განახლება</h2>
      {pilot&&<p>პილოტში განახლება ბარათის გარეშე მოწმდება. კრედიტების შევსება ცალკე ირთვება.</p>}
      {legacy&&<p>წინა სატესტო მერჩანტის შეკვეთაზე განახლება სიმულაციაა.</p>}
      {!canRenew?<p>გადახდა ერთჯერადია. ვადის გასვლის შემდეგ შეგიძლია ხელახლა აირჩიო ტარიფი.</p>:<>
      <p>{m.demo_renew?"ჩართულია. გამორთვისას დაგეგმილი ცვლილებაც გაუქმდება.":"გამორთულია. ვადის გასვლისას ფასიანი ფუნქციები შეჩერდება."} სატესტო ბარათიდან თანხა არ ჩამოიჭრება.</p>
      {!m.demo_renew&&next?<p>განახლების ჩასართავად ჯერ გააუქმე დაგეგმილი ცვლილება.</p>:<Change order={m} action={m.demo_renew?"stop":"renew"} label={m.demo_renew?"განახლების გამორთვა":"განახლების ჩართვა"}/>}</>}</section>}
    {!compareFree&&<section className="cab-panel"><h2>გაუქმება და თანხის დაბრუნება</h2>
      <p>პირველი რეალური გადახდიდან 30 დღის განმავლობაში შეგიძლია მოითხოვო გამოწერის საფასურის დაბრუნება. სატესტო გადახდა ამ ვადას არ იწყებს.</p>
      {m&&!pending&&!refundPending&&first&&deadline&&!first.demo_refund_at&&deadline.getTime()>=readAt&&m.cycle_start.getTime()===first.cycle_start?.getTime()&&
        <details><summary>გამოწერის გაუქმება და თანხის დაბრუნება</summary>
          <p>განახლება შეჩერდება. დაბრუნების დადასტურების შემდეგ პაკეტის მოქმედება დასრულდება. შენახული მონაცემები დაგრჩება. ოპერაცია სატესტოა.</p>
          <Change order={first} action="refund" label="გაუქმების დადასტურება"/>
        </details>}
      <Link href="/refunds">დაბრუნების წესები →</Link>
    </section>}
  </>
}
