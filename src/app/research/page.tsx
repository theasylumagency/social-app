import Link from "next/link"
import { subscribed } from "../../lib/brand/access"
import { notFound,redirect } from "next/navigation"
import { currentSession } from "../_server/auth"
import { testingPayments } from "../_server/sandbox"
import { getDatabasePool } from "../_server/database"
import { visitor } from "../_server/visitor"
import { getPending,homeState,type DocumentRow } from "../../lib/preview/store"
import { selection } from "../../lib/billing/orders"
import { Frame } from "../cabinet/frame"

export const dynamic="force-dynamic"
export const metadata={title:"ბიზნესის პირველი კვლევა — UNDA",robots:{index:false,follow:false}}
const errors:Record<string,string>={
  invalid:"მიუთითე საჯარო ვებსაიტის დომენი, მაგალითად unda.pro.",
  unavailable:"გვერდის წაკითხვა ვერ მოხერხდა. გადაამოწმე მისამართი. ლიმიტი არ დაგიხარჯავს.",
  insufficient:"გვერდზე კვლევისთვის საკმარისი ტექსტი ვერ ვიპოვეთ. ლიმიტი არ დაგიხარჯავს.",
  stale:"დროებითი კვლევა ამ ბრაუზერში აღარ იძებნება. შეამოწმე შენახული კვლევები ან დაბრუნდი იმ მოწყობილობაზე, სადაც დაიწყე.",
  busy:"ახლა ბევრი მოთხოვნაა. გთხოვ, ცოტა ხანში სცადო.",
  quota:"უფასო კვლევების ლიმიტი ამოწურულია. შენახული შედეგების ნახვა კვლავ შეგიძლია."
}
function Report({row}:{row:DocumentRow}){
  const info=row.snapshot
  return <>
    <span className="cab-tag">საიტზე ნაპოვნი ინფორმაცია</span>
    <h2>{info.name}</h2>
    {info.description&&<p>{info.description}</p>}
    {info.topics.length>0&&<><h3>რა ჩანს მთავარ გვერდზე</h3><ul>{info.topics.map(t=><li key={t}>{t}</li>)}</ul></>}
    <h3>რა შეიძლება დავაზუსტოთ</h3>
    <p>{info.contact?"საკონტაქტო ბმული ჩანს. რა უნდა იცოდეს მომხმარებელმა, სანამ დაგიკავშირდება? პასუხი პირველი პოსტის თემად გამოგადგება.":"პირდაპირი სატელეფონო ან ელფოსტის ბმული ვერ ვიპოვეთ. თუ შეკვეთებს სხვა არხით იღებ, მიუთითე როგორ დაგიკავშირდნენ."}</p>
    <p className="cab-help">წყარო <a href={info.url} target="_blank" rel="noopener noreferrer">{info.url} ↗</a> · {row.created_at.toLocaleDateString("ka-GE",{timeZone:"Asia/Tbilisi"})}</p>
  </>
}
export default async function Research({searchParams}:{searchParams:Promise<{view?:string;issue?:string;plan?:string;period?:string}>}){
  if(!testingPayments())notFound()
  const args=await searchParams
  const s=await currentSession(), user=s?.user.emailVerified?s.user:null
  const plan=selection(args.plan,args.period)
  const choice=plan?"&plan="+plan.plan+"&period="+plan.period:""
  const fields=plan?<><input type="hidden" name="plan" value={plan.plan}/><input type="hidden" name="period" value={plan.period}/></>:null
  const db=getDatabasePool()
  if(user&&await subscribed(db,user.id))redirect("/cabinet?tab=brand&library=1"+choice+"#research")
  const pending=await getPending(db,(await visitor()).browser)
  const state=user?await homeState(db,user.id):null
  const selected=state?.list.find(r=>r.id===args.view)
  return <Frame {...(user?{name:user.name||"ანგარიში"}:{})} tab="research" choice={choice}>
    <div><span className="cab-tag">UNDA Social</span><h1>{user?"ჩემი კვლევები":"რას ამბობს შენი ვებსაიტი ბიზნესზე?"}</h1>
    <p>{state?"დამატებითი კვლევები დარჩა — "+state.remaining+" / 2. შენახული შედეგის ნახვა ლიმიტს არ ამცირებს.":"7 დღეში ერთი ბიზნესის კვლევა შეგიძლია უფასოდ, რეგისტრაციის გარეშე."}</p></div>
    {typeof args.issue==="string"&&Object.hasOwn(errors,args.issue)&&<p className="cab-alert" role="alert">{errors[args.issue]}</p>}
    {pending&&<section className="cab-panel"><Report row={pending}/>
      {user?<form method="post" action="/research/action">{fields}<input type="hidden" name="save" value={pending.id}/><button className="cab-button">ამ კვლევის შენახვა ჩემს ანგარიშში</button></form>:
      <><h3>შეინახე კვლევა</h3><p>ელფოსტის დადასტურების შემდეგ კიდევ ორ ბიზნესს უფასოდ შეისწავლი. ამ შედეგის შესანახად იმავე ბრაუზერით დაბრუნდი 7 დღის განმავლობაში.</p>
      <div className="cab-actions"><Link href="/register?next=%2Fresearch" className="cab-button">რეგისტრაცია და შენახვა</Link><Link href="/login?next=%2Fresearch">უკვე მაქვს ანგარიში</Link></div></>}
      </section>}
    {selected&&<section className="cab-panel"><Report row={selected}/><p>კვლევა შენახულია.</p>
      <Link href={"/cabinet?tab=brand&use="+selected.id+choice}>ბრენდის პროფილისთვის არჩევა →</Link></section>}
    {(!state?!pending:state.remaining>0)&&<section className="cab-panel">
      <h2>{pending||selected?"სხვა ბიზნესის კვლევა":"ბიზნესის ვებსაიტი"}</h2>
      <p>ვკითხულობთ საჯარო მთავარი გვერდის აღწერასა და სათაურებს. ეს პირველადი კვლევაა. სოციალური ქსელების გვერდებს ამ ეტაპზე არ ვამუშავებთ.</p>
      <form action="/research/action" method="post" className="cab-url">{fields}
        <input name="scope" type="hidden" value={user?"user":"guest"}/>
        <input required maxLength={260} name="website" aria-label="საჯარო ვებსაიტი" placeholder="მაგ. unda.pro" inputMode="url" autoCapitalize="none" spellCheck={false}/>
        <button className="cab-button">{user?"კვლევა და შენახვა":"კვლევის დაწყება"} ↗</button>
      </form>
      <p className="cab-help">მიუთითე მხოლოდ საჯარო დომენი. {user?"შედეგი პირად კაბინეტში შეინახება.":"დროებით შედეგს ამ ბრაუზერში 7 დღით შეინახავ."}</p>
    </section>}
    {state&&<section className="cab-panel"><h2>შენახული კვლევები</h2>
      {!state.list.length&&<p>აქ გამოჩნდება შენ მიერ შენახული ბიზნესები.</p>}
      {state.list.map(item=><Link key={item.id} className="cab-row" href={"/research?view="+item.id+choice}><strong>{item.domain}</strong><span>ნახვა ↗</span></Link>)}
      <Link href={choice?"/cabinet?"+choice.slice(1):"/cabinet"}>← პირადი კაბინეტი</Link></section>}
  </Frame>
}
