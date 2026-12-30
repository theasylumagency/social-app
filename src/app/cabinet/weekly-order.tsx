import Image from "next/image"
import { useContext, type FormEvent } from "react"
import { VIDEO_10S_CREDITS } from "../../application/subscriptions/catalog.mjs"
import { displayDate } from "../../application/dashboard/model"
import type { OrderView } from "../../lib/brand/production-order"
import { EditorContext, visit } from "./weekly-dialogue"

export const orderStep = {
  quote: "მონახაზები განსახილველად",
  working: "პოსტები მზადდება",
  partial: "მომზადება ნაწილობრივ დასრულდა",
  done: "პოსტები მზადაა",
}

export function OrderLink() {
  const controls=useContext(EditorContext)
  const order=controls?.desk.order
  if(!controls || !order)return null
  const label=order.state==="quote"
    ? order.blocked.length ? "რა დარჩა მოსამზადებელი" : "მომზადების ღირებულება · "+order.total+" კრედიტი"
    : order.state==="working" ? "მასალები · "+order.finished+" / "+order.units : "შედეგის ნახვა"
  const id=controls.prefix+"-order"
  return <button type="button" className="cab-tool wo-link" aria-controls={id}
    onClick={()=>visit(id)}>{label} ↓</button>
}

function Moves({order}:{order:OrderView}) {
  if(!order.moves.length)return null
  return <div className="wo-moves">
    <strong>{order.state==="quote"?"რედაქტორი თარიღების შეცვლას გთავაზობს":"განახლებული თარიღები"}</strong>
    <ul>{order.moves.map(move=><li key={move.postKey}>
      <span>{move.title}</span>
      <strong>{displayDate(move.from)} → {displayDate(move.to)}</strong>
      {move.reason && <small>{move.reason}</small>}
    </li>)}</ul>
  </div>
}

function PlanCost({order}:{order:OrderView}) {
  const {total,lines,balance,reused}=order
  return <>
    <table className="wo-cost">
      <thead><tr><th scope="col">მასალა</th><th scope="col">რაოდენობა</th><th scope="col">კრედიტები</th></tr></thead>
      <tbody>{lines.map((line,i)=><tr key={i}>
        <th scope="row">{line.label}</th><td>{line.count}</td><td>{line.credits}</td>
      </tr>)}</tbody>
      <tfoot><tr><th scope="row" colSpan={2}>სულ</th><td>{total}</td></tr></tfoot>
    </table>
    {lines.some(line=>line.label==="ვიდეოს საწყისი კადრი" && line.credits>0) &&
      <small>ვიდეოს ყოველი გენერირებული წამი {VIDEO_10S_CREDITS/10} კრედიტი ღირს. საწყისი კადრი ცალკე ფასდება. თუ კადრი შეიქმნა, მისი საფასური მაშინაც ჩამოგეჭრება, როცა ვიდეოს შექმნა ვერ ხერხდება.</small>}
    {reused>0 && <small>მასალას {reused} შემთხვევაში ხელახლა გამოვიყენებთ, დამატებითი ხარჯის გარეშე.</small>}
    <dl className="wo-balance">
      <div><dt>ხელმისაწვდომია</dt><dd>{balance} კრედიტი</dd></div>
      {balance>=total ? <div><dt>მომზადების შემდეგ დაგრჩება</dt><dd>{balance-total} კრედიტი</dd></div>
        : <div><dt>გაკლია</dt><dd>{total-balance} კრედიტი</dd></div>}
    </dl>
  </>
}

function ProductionProgress({order}:{order:OrderView}) {
  const {state,finished,units,spent,total}=order
  return <>
    <div className="wo-progress" aria-live="polite">
      <h3>{orderStep[state]}</h3>
      {state==="working" && <p>{order.count} პოსტისთვის {units} მასალას ვამზადებთ.{" "}
        {order.activity==="movie"?"ახლა ვიდეოზე ვმუშაობთ.":order.activity==="images"?"ახლა სურათებზე ვმუშაობთ.":
          "შეკვეთა რიგშია. ხელახლა გაგზავნა საჭირო არ არის."}</p>}
      {units>0 && <div>
        <progress value={finished} max={units} aria-label="დამუშავებული მასალები"/>
        <span>{finished} / {units}</span>
      </div>}
      <p>ჩამოიჭრა {spent} კრედიტი{state==="working"?" · შეთანხმებული ხარჯი "+total+" კრედიტია":""}.</p>
      {state==="partial" && <p>შექმნილი მასალები შენახულია. რაც ვერ მომზადდა, იმაში კრედიტი არ ჩამოგეჭრა.</p>}
      {order.blocked.map((message,i)=><p key={i}>{message}</p>)}
    </div>
    {state==="working" && <p>შედეგები ავტომატურად განახლდება. შეგიძლია მოგვიანებითაც დაბრუნდე.</p>}
    <p>თითოეულ პოსტს ზემოთ, შესაბამის თარიღთან ნახავ. გამოქვეყნება ცალკე დასტურდება.</p>
  </>
}

/** The only paid intent is the submit event on this specific, server-priced quote.
 * Acknowledging an old signoff, navigating or refreshing never resends an order. */
export function WeeklyOrder() {
  const controls=useContext(EditorContext)
  const order=controls?.desk.order
  if(!controls || !order)return null
  const {desk,send,disabled,prefix,ordering,orderError,refresh}=controls
  const legacy=!!desk.texts?.approved && order.state==="quote"
  const changes=desk.turns.some(t=>t.action==="apply" || t.status==="pending")
  const allowed=desk.writable && !changes && !controls.approved && desk.stage==="copy"
  const quote=order.state==="quote"
  const eligible=quote && allowed && !order.blocked.length && order.count>0 &&
    Number.isSafeInteger(order.total) && order.total>=0 && order.balance>=order.total && !!order.quoted
  const id=prefix+"-order"
  function create(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if(eligible && !disabled)send("produce",new FormData(event.currentTarget))
  }
  return <section className="wo-order" id={id} tabIndex={-1} aria-labelledby={id+"-heading"}>
    <div className="wo-heading" id={id+"-heading"}>
      {quote ? <h3>{eligible?"კვირის პოსტების ღირებულება":"პოსტების მომზადება"}</h3> : <strong>კვირის პოსტები · {order.count}</strong>}
    </div>
    {legacy && <div className="wo-legacy">
      <p>შეგიძლია გააუქმო ბოლო თანხმობა. ყველა მონახაზი უცვლელი დარჩება.</p>
      {allowed && <button type="button" className="cab-tool" disabled={disabled}
        onClick={()=>send("reopen",new FormData())}>მონახაზებთან დაბრუნება</button>}
    </div>}
    <Moves order={order}/>
    {quote ? <>
      {(!!order.lines.length || !order.blocked.length) && <PlanCost order={order}/>}
      {order.blocked.length>0 && <div className="wo-blocked">
        {order.blocked.map((message,i)=><p key={i}>{message}</p>)}
      </div>}
      {changes && <p>გადახედე რედაქტორთან მიმოწერას. ცვლილებების შეთანხმების შემდეგ ღირებულებას აქვე ნახავ.</p>}
      {order.balance<order.total && <a href="/cabinet?tab=usage#purchase">კრედიტების დამატება</a>}
      {eligible && <>
        <p>ამ მოქმედებით მონახაზებს{order.moves.length?" და ახალ თარიღებს":""} დაადასტურებ და პოსტების მომზადება დაიწყება.
          {order.total>0 && " კრედიტებს დავჯავშნით და მხოლოდ წარმატებით შექმნილი მასალის საფასურს ჩამოგაჭრით."}</p>
        <form onSubmit={create} key={order.quoted}>
          <input type="hidden" name="quoted" value={order.quoted}/>
          <input type="hidden" name="approved" value="yes"/>
          <button type="submit" className="cab-button" disabled={disabled} aria-describedby={id+"-note"}>
            შევქმნათ {order.count} პოსტი · {order.total} კრედიტი
          </button>
        </form>
        <p id={id+"-note"}>მზა პოსტებს აქვე გაჩვენებთ. გამოქვეყნებას ცალკე დაადასტურებ.</p>
      </>}
    </> : <ProductionProgress order={order}/>}
    {ordering && <div role="status">{ordering==="reopen"?"მონახაზებს ვხსნით…":"შეკვეთას ვამოწმებთ…"}</div>}
    {orderError && <div role="alert">
      {orderError} <button type="button" className="cab-tool" onClick={refresh}>მდგომარეობის გადამოწმება</button>
    </div>}
    {(desk.writable || !!desk.turns.length) && <button type="button" className="cab-tool wo-chat"
      onClick={()=>visit(prefix+"-chat",true)}>{changes?"მიმოწერის ნახვა":"რედაქტორთან საუბარი"} ↑</button>}
  </section>
}

// Private media uses the authenticated cabinet endpoint, not a public CDN.
export function OrderMedia({postKey,title}:{postKey:string;title:string}) {
  const order=useContext(EditorContext)?.desk.order
  const items=order?.media.filter(item=>item.postKey===postKey && item.url.startsWith("/cabinet/brand?"))
    .sort((a,b)=>a.slot-b.slot)
  if(!items?.length)return null
  return <div className="wo-media">{items.map(item=>{
    const label=title+" · "+(item.reference?"ვიდეოს საწყისი კადრი":item.kind==="video"?"ვიდეო":"სურათი "+(item.slot+1))
    return item.kind==="video" ? <video key={item.slot} controls playsInline preload="metadata" aria-label={label} src={item.url}/>
      : <a key={item.slot} target="_blank" rel="noopener noreferrer" href={item.url}>
          <Image unoptimized width={480} height={480} alt={label} src={item.url}/>
          {item.reference ? <span>საწყისი კადრი</span> : items.length>1 && <span>{item.slot+1}</span>}
        </a>
  })}</div>
}
