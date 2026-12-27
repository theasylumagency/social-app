import Link from "next/link"
import { capacity, changeQuote, contractSelection, nextExtra, upgradeAmount, type Membership } from "../../lib/billing/orders"
import { MANAGER_EXTRA_MONTHLY_GEL, MANAGER_EXTRA_ANNUAL_GEL, MANAGER_EXTRA_CREDITS } from "../../application/subscriptions/catalog.mjs"

const price=(tetri:number)=>(tetri/100).toLocaleString("ka-GE",{maximumFractionDigits:2})+" ₾"
const brand="/cabinet?tab=brand"
const manage="/cabinet?tab=subscription"
const target=(n:number)=>manage+"&slots="+n+"#manager-seats"
const fee=(period:string)=>period==="year"?"წელიწადში":"თვეში"
export function ManagerSeats({m,count,readAt,actor,requested}:{
  m:Membership;count:number;readAt:number;actor:string;requested:number
}){
  const current=capacity(m.access_plan,m.manager_extra)
  const selected=Number.isInteger(requested)&&requested>=3&&requested<=10?requested:current
  const q=contractSelection(m,selected===10?"agency":"studio",m.access_period,selected===10?0:selected-3)!
  const preview=changeQuote(m,q,readAt)
  const next=m.next_plan&&contractSelection(m,m.next_plan,m.next_period,nextExtra(m))
  const pilot=m.merchant_id==="pilot"
  const end=m.cycle_end.toLocaleDateString("ka-GE",{day:"numeric",month:"long",year:"numeric",timeZone:"Asia/Tbilisi"})
  const fields=<>
    <input type="hidden" name="id" value={m.id}/>
    <input type="hidden" name="previous" value={m.manager_extra??0}/>
    <input type="hidden" name="plan" value={q.plan}/>
    <input type="hidden" name="period" value={m.access_period}/>
    <input type="hidden" name="extra" value={q.extra}/>
    <input type="hidden" name="end" value={m.cycle_end.toISOString()}/>
  </>
  return <section id="manager-seats" className="cab-panel vc-stack">
    <div><span className="cab-tag">Manager · {count} აქტიური ბრენდი</span>
      <h2>ბრენდების რაოდენობა</h2>
      <p>შეგიძლია მართო {current} ბრენდი. ყოველ დამატებით ადგილზე მიიღებ {MANAGER_EXTRA_CREDITS} საერთო კრედიტს თვეში.</p>
      <p className="cab-help">დამატებითი ადგილი ღირს {MANAGER_EXTRA_MONTHLY_GEL} ₾ თვეში ან {MANAGER_EXTRA_ANNUAL_GEL} ₾ წელიწადში. მეათე ბრენდისთვის საჭიროა Agency.</p>
    </div>
    {next?<div role="status">
      <p>{end} · {m.demo_renew?"შემდეგი განახლება":"განახლების შემთხვევაში"} — {next.name}, {next.brands}, {price(next.amount)} {fee(next.period)}.</p>
      <p>ამ ვადამდე მიმდინარე პაკეტი შენარჩუნდება. ლიმიტის ხელახლა შესაცვლელად ჯერ გააუქმე დაგეგმილი ცვლილება.</p>
      <form method="post" action="/sandbox/manage"><input type="hidden" name="id" value={m.id}/>
        <button className="cab-button" name="action" value="undo">დაგეგმილი ცვლილების გაუქმება</button>
      </form>
    </div>:<>
      <nav className="cab-actions" style={{display:"flex",flexWrap:"wrap",gap:"0.5rem"}} aria-label="რამდენი ბრენდის მართვა გსურს?">
        {Array.from({length:8},(_,i)=>i+3).map(n=>
          <Link key={n} className={selected===n?"cab-button":""} style={{display:"inline-flex",minWidth:42,minHeight:42,padding:8,justifyContent:"center",alignItems:"center",border:"1px solid currentColor",borderRadius:10}} href={target(n)} prefetch={false}
            aria-label={n+" ბრენდი"+(n===10?" · Agency":"")} aria-current={selected===n?"true":undefined}>{n}</Link>)}
      </nav>
      {current===selected?<div className="cab-actions">
        <Link className="cab-button" prefetch={false} href={target(current+1)}>{current===9?"Agency-ზე გადასვლა":"ადგილის დამატება"}</Link>
        {current>3&&<Link prefetch={false} href={target(current-1)}>ადგილის გაუქმება</Link>}
      </div>:<div className="vc-stack" aria-live="polite">
        <div className="vc-row"><span>{q.name} · {selected} ბრენდი</span><strong>{price(q.amount)} {fee(q.period)}</strong></div>
        <div className="vc-row"><span>საერთო კრედიტები თვეში</span><strong>{q.credits}</strong></div>
        {selected>current?preview&&(pilot?!!actor:!!upgradeAmount(m,q,readAt))?<><p>დარჩენილია {preview.remaining} დღე {preview.days} დღიდან. პერიოდი დასრულდება {end}.</p>
          <div className="vc-row"><span>დღეს გადასახდელი სხვაობა</span><strong>{price(preview.amount)}</strong></div>
          {pilot?<form key={selected} className="vc-stack" method="post" action="/sandbox/manage">
            {fields}
            <input type="hidden" name="action" value="pilot-slots"/>
            <input type="hidden" name="actor" value={actor}/>
            <input type="hidden" name="start" value={m.cycle_start.toISOString()}/>
            <input type="hidden" name="amount" value={preview.amount}/>
            <label className="vc-check"><input type="checkbox" name="renew" value="yes"/> მსურს ავტომატური განახლება · {price(q.amount)} {fee(q.period)}</label>
            <small>ბარათის გარეშე ვამოწმებთ. თანხა არ ჩამოგეჭრება. {m.demo_renew&&"ახალი ფასით განახლებისთვის ხელახლა მონიშნე თანხმობა. მონიშვნის გარეშე განახლება შეწყდება."}</small>
            <div><button className="cab-button" name="confirm" value="pilot-slots">{selected===10?"Agency-ზე გადასვლის დადასტურება":"დამატების დადასტურება"}</button></div>
          </form>:<Link className="cab-button" prefetch={false} href={"/sandbox?plan="+q.plan+"&period="+q.period+(q.extra?"&extra="+q.extra:"")}>გადახდის პირობების ნახვა →</Link>}
        </>:<p>პერიოდის დასრულებამდე ცვლილების დადასტურებას ვეღარ მოვასწრებთ. სცადე განახლების შემდეგ.</p>
        :count>selected?<p>ჯერ გადაიტანე {count-selected} ბრენდი <Link href={brand+"#my-brands"}>არქივში</Link>. მათი ისტორია შენარჩუნდება.</p>
        :<form method="post" action="/sandbox/manage" className="vc-stack">
          {fields}
          <input type="hidden" name="action" value="reduce"/>
          <p>გაუქმდება {current-selected} დამატებითი ადგილი მიმდინარე პერიოდის ბოლოს ({end}). მიმდინარე პერიოდის საფასური და კრედიტები უცვლელია. {m.demo_renew?"შემდეგი განახლებისას გადაიხდი "+price(q.amount)+".":"ავტომატური განახლება გამორთული დარჩება."}</p>
          <div><button className="cab-button" name="confirm" value="reduce">გაუქმების დაგეგმვა</button></div>
        </form>}
        <Link href={target(current)}>უკან</Link>
      </div>}
    </>}
    {count<current&&(!next||count<capacity(next.plan,next.extra))&&<Link href={brand+"&add=1#profile"}>ბრენდის დამატება თავისუფალ ადგილზე →</Link>}
    <small>კლიენტის შესაცვლელად გადაიტანე მისი ბრენდი <Link href={brand+"#my-brands"}>არქივში</Link>. ადგილი გათავისუფლდება და ახალი ბრენდის დამატება უფასო იქნება.</small>
  </section>
}
