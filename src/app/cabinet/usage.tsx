import {CreditGuide,creditPrice} from "../credit-guide"
import {CopyTestCard} from "../sandbox/_parts/controls"
import Link from "next/link"
import {randomUUID} from "node:crypto"
import type {Pool} from "pg"
import {ensurePersonalWorkspace} from "../../infrastructure/postgres/workspace-store"
import {readVisualWallet} from "../../infrastructure/postgres/visual-credit-store"
import {readCreditPayments} from "../../lib/billing/credit-payments"
import {CREDIT_LIMIT,CREDIT_UNIT_TETRI} from "../../lib/billing/credit-queue"
import {SUBSCRIPTION_PLANS} from "../../application/subscriptions/policy"
import {BuyCredits,RefillSettings} from "./credit-controls"

const date=(d:Date|string,time=false)=>new Date(d).toLocaleString("ka-GE",{timeZone:"Asia/Tbilisi",day:"numeric",month:"short",year:"numeric",...(time?{hour:"2-digit",minute:"2-digit"}:{})})
const gel=(amount:number)=>(amount/100).toFixed(2)+" ₾"
const reasons:Record<string,string>={subscription_allowance:"ტარიფის ჩარიცხვა",allowance_expired:"პერიოდი დასრულდა",credit_purchase:"დამატებითი კრედიტები",generation_success:"შექმნილი გამოსახულება",video_success:"შექმნილი ვიდეო",manual_adjustment:"ბალანსის შესწორება",demo_seed:"საწყისი კრედიტები"}
const status:Record<string,string>={refunded:"თანხა დაბრუნებულია",review:"საჭიროა გადამოწმება",reversed:"დაბრუნებულია",approved:"დადასტურებულია",queued:"რიგშია",processing:"მოწმდება",created:"გადასახდელია",cancelled:"გაუქმებულია",expired:"ვადა გავიდა",declined:"უარყოფილია",failed:"ვერ შესრულდა"}
const messages:Record<string,string>={
  pilot:"სატესტო გამოწერა ჩაირთო. კლიენტის გადახდა 0 ₾. ვიზუალების გენერაციის ხარჯს UNDA ფარავს.",
  rate:"ერთ საათში დასაშვებია ხუთი შესყიდვა. სცადე მოგვიანებით.",saved:"შევსების პარამეტრები შენახულია.",disabled:"ავტომატური შევსება გამორთულია.", invalid:"შეამოწმე კრედიტების რაოდენობა და გადასახდელი თანხა.",
  limit:"თვის ლიმიტი ამ შევსებას არ ჰყოფნის. შეგიძლია კრედიტები ხელით შეიძინო.",unavailable:"კრედიტების შეძენა ახლა მიუწვდომელია. შეამოწმე გამოწერის სტატუსი.",
  pending:"გადახდის დადასტურებას ველოდებით. განმეორებით ნუ გადაიხდი.",gateway:"გადახდის სტატუსი შესამოწმებელია. ახალი გადახდის დაწყებამდე განაახლე სტატუსი.",
  card:"ავტომატური შევსებისთვის საჭიროა შენახული სატესტო ბარათი.",inactive:"შევსება შეჩერდა. ჩასართავად ხელახლა შეამოწმე პირობები.",
  period:"შევსების პერიოდი დასრულდა.",price:"ფასი შეიცვალა. ავტომატური შევსებისთვის საჭიროა ახალი პირობების დადასტურება.",
}
const plans="/cabinet?tab=subscription"
const payment="/sandbox/manage?section=credits"
export async function Usage({pool,userId,credit}:{pool:Pool;userId:string;credit:string}){
  const access=await ensurePersonalWorkspace(pool,userId)
  // Settle this user's pending order before reading the balance shown on return.
  const p=await readCreditPayments(pool,access,credit==="result")
  const w=await readVisualWallet(pool,access)
  const latest=p.orders[0], s=p.settings, period=w.period
  const previousTest=p.live&&period?.sandboxOrder
  const allowedIssue=!p.live||["rate","invalid","unavailable","pending","gateway"].includes(credit)
  const message=[allowedIssue?credit:"",p.issue].find((key):key is string=>!!key&&Object.hasOwn(messages,key))
  const open=p.orders.find(o=>["created","queued","processing"].includes(o.state))
  const name=period&&Object.hasOwn(SUBSCRIPTION_PLANS,period.plan)?SUBSCRIPTION_PLANS[period.plan as keyof typeof SUBSCRIPTION_PLANS].name:"ტარიფი"
  const scale=Math.max(w.remainingCredits,(period?.quota??0)+w.purchasedCredits,1)
  return <div className="vc-stack vc-page">
    <header><span className="cab-tag">გამოყენება · ყველა ბრენდი</span><h1>კრედიტები</h1></header>
    {message&&<p role="status" className={["saved","disabled"].includes(message)?"cab-notice":"cab-alert"}>{messages[message]}</p>}
    {!message&&credit==="result"&&latest&&<p role="status" className="cab-notice">{p.live?"გადახდა":p.local?"პილოტი · ბარათის გარეშე":"სატესტო გადახდა"} · {status[latest.state]??"მოწმდება"} · {latest.quantity} კრედიტი</p>}
    <div className="vc-grid">
      <section className="vc-stack cab-panel">
        <div className="vc-row"><strong className="vc-balance">{w.availableCredits}</strong><span>{period?"ხელმისაწვდომია":"შენარჩუნებულია"}</span></div>
        <div className="vc-meter" aria-hidden="true"><span style={{width:100*w.includedCredits/scale+"%"}}/><span style={{width:100*w.purchasedCredits/scale+"%"}}/></div>
        <div className="vc-row"><span>{name} · ამ თვეში დარჩა</span><strong>{w.includedCredits}{period?" / "+period.quota:""}</strong></div>
        <div className="vc-row"><span>{p.live&&!previousTest?"შეძენილი":"შეძენილი · სატესტო"}</span><strong>{w.purchasedCredits}</strong></div>
        {!!w.reservedCredits&&<div className="vc-row"><span>ჯავშანი · მუშავდება</span><strong>{w.reservedCredits}</strong></div>}
        <p className="cab-help">{period?"პერიოდის ბოლო · "+date(period.end)+". ჯერ ტარიფის კრედიტები იხარჯება. თვის გამოუყენებელი კვოტა არ დაგროვდება.":
          w.purchasedCredits?"შეძენილ კრედიტებს გამოწერის აღდგენისთანავე გამოიყენებ.":"კრედიტები ფასიან ტარიფებში შედის."}</p>
        <p className="cab-help">ყველა ბრენდი ერთ ბალანსს იყენებს. პოსტის ტექსტის მომზადება და საკუთარი მასალის ატვირთვა კრედიტებს არ ხარჯავს.</p>
        <div><Link href={plans}>{period?"გამოწერის მართვა":"ტარიფების ნახვა"} →</Link></div>
      </section>
      <section className="vc-stack cab-panel" id="purchase">
        <h2>კრედიტების შეძენა</h2>
        <p>{p.live?"1 დამატებითი კრედიტი":"დამატებითი კრედიტის სატესტო ფასი"} — {creditPrice}.</p>
        <p className="cab-help"><CreditGuide/></p>
        {previousTest&&<p className="cab-help">სატესტო კრედიტების გამოყენება ამ პერიოდის ბოლომდე შეგიძლია. დამატებითი კრედიტების შესაძენად საჭიროა ფასიანი გამოწერა.</p>}
        {p.local&&<p className="cab-help">შიდა პილოტი · კრედიტები პირდაპირ დაგემატება. Flitt არ გაიხსნება და თანხა არ ჩამოგეჭრება. სატესტო ნაშთი მომდევნო თვეში გადადის და რეალურ შენაძენებად არ ჩაითვლება.</p>}
        {!p.live&&p.ready&&period&&!p.local&&<details><summary>სატესტო ბარათის მონაცემები</summary><div className="vc-row"><b>4444 5555 1111 6666</b><CopyTestCard/></div><small>ვადა 12/30 · CVV 123</small>
          <small>სატესტო ნაშთი თვიდან თვეში გადადის. რეალურ გადახდებზე გადასვლისას ის ცალკე დარჩება.</small></details>}
        {open?<><p role="status">{open.quantity} კრედიტი · {gel(open.amount)} · {status[open.state]}</p>
          {open.resume&&<form action={payment} method="post">
            {p.live&&<><input type="hidden" name="actor" value={userId}/><input type="hidden" name="mode" value="live"/></>}
            <input type="hidden" name="id" value={open.id}/><button className="cab-button" name="action" value="resume">გადახდის გაგრძელება →</button></form>}
          <a href="/cabinet?tab=usage&credit=result">სტატუსის განახლება →</a></>:
        previousTest?null:p.ready&&period?<BuyCredits liveActor={p.live?userId:""} local={p.local} unit={CREDIT_UNIT_TETRI} max={CREDIT_LIMIT} requestId={randomUUID()} canSave={p.canSave&&!s.enabled}/>:
          <p className="cab-help">{period?"კრედიტების შეძენა ახლა მიუწვდომელია.":"კრედიტების შეძენას აქტიური გამოწერა სჭირდება."}</p>}
      </section>
    </div>
    {!p.live&&p.ready&&period&&<section className="vc-stack cab-panel">
      <div className="vc-row"><h2>ავტომატური შევსება</h2><strong>{s.enabled?"ჩართულია":"გამორთულია"}</strong></div>
      {s.enabled&&<p>ზღვარი · {s.threshold} კრედიტი. თითო შევსება · {s.quantity} კრედიტი, {gel(s.quantity*CREDIT_UNIT_TETRI)}.</p>}
      {(s.enabled||s.spent>0||s.pending>0)&&<p>ამ პერიოდში დაიხარჯა {gel(s.spent)} · მუშავდება {gel(s.pending)} · ლიმიტი {gel(s.limit)}</p>}
      <details open={["invalid","card","limit"].includes(credit)}><summary>{s.enabled?"პირობების შეცვლა":"ზღვრისა და ლიმიტის არჩევა"}</summary>
        <RefillSettings settings={s} unit={CREDIT_UNIT_TETRI} max={CREDIT_LIMIT} remaining={w.remainingCredits} hasCard={p.local||p.hasCard} canSave={p.local||p.canSave}/>
      </details>
      {s.enabled&&<form method="post" action={payment}><button className="cab-tool" name="action" value="disable">ავტომატური შევსების გამორთვა</button></form>}
      <small>გამოწერის ავტომატურ განახლებას ცალკე მართავ. ჯავშანი ან კვოტის ვადის გასვლა გადახდას არ გამოიწვევს.</small>
    </section>}
    {w.history.length>0&&<section className="vc-stack"><h2>ბოლო ოპერაციები</h2>
      <ul className="vc-log">{w.history.map(item=><li key={item.id}><div>{reasons[item.reason]??"ბალანსის ცვლილება"}{item.brand?" · "+item.brand:""}<small>{date(item.createdAt,true)}</small></div>
        <strong className={item.delta>0?"vc-plus":""}>{item.delta>0?"+":""}{item.delta}</strong></li>)}</ul>
    </section>}
    {p.orders.length>0&&<details><summary>{p.live?"კრედიტების შეძენის ისტორია":"სატესტო გადახდების ისტორია"}</summary>
      <ul className="vc-log">{p.orders.map(o=><li key={o.id}><div>{o.automatic?"ავტომატური შევსება":"შეძენა"} · {o.quantity} კრედიტი<small>{date(o.createdAt,true)} · {status[o.state]??"მოწმდება"}</small></div><strong>{gel(o.amount)}</strong></li>)}</ul>
    </details>}
  </div>
}
