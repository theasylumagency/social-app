import Link from "next/link"
import { verified,orders } from "../_server/sandbox"
import { getDatabasePool } from "../_server/database"
import { visitor } from "../_server/visitor"
import { active,selection,type Order } from "../../lib/billing/orders"
import { getPending,homeState } from "../../lib/preview/store"
import { BrandDraft } from "../sandbox/_parts/controls"
import { Frame } from "./frame"

export const metadata={title:"პირადი კაბინეტი — UNDA Social",robots:{index:false,follow:false}}
const sections=[
  {id:"brand",label:"ბრენდი",question:"ვისთვის ვმუშაობთ?",items:[
    ["საქმე","„თიხა“ პატარა სახელოსნოა. ხელით ამზადებს ჭიქებს ყოველდღიური გამოყენებისთვის."],
    ["მყიდველი","ხშირად წყვილ ჭიქას ეძებს და აინტერესებს, რით განსხვავდება ერთი მეორისგან."],
    ["ხმა","ვეუბნებით, როგორ ვმუშაობთ. მასალასა და ფორმაზე თავად კერამიკოსი საუბრობს."]]},
  {id:"strategy",label:"სტრატეგია",question:"რას ვუხსნით მყიდველს?",items:[
    ["მიზანი","შეკვეთამდე დავანახოთ, რატომ არ არის ხელით გაკეთებული ორი ჭიქა ზუსტად ერთნაირი."],
    ["მიდგომა","ერთ ფოტოზე გვერდიგვერდ ვაჩვენოთ ერთი სერიის ორი ჭიქა. მეორე კადრში გამოჩნდეს, როგორ იღებს ფორმას ჭიქის პირი."],
    ["რის მიხედვით შევაფასებთ","კვირის ბოლოს გადავხედოთ, რა კითხვები დაგვისვეს და რომელი პოსტი შეინახეს."]]},
  {id:"week",label:"კვირის გეგმა",question:"ერთი კვირა სახელოსნოში",items:[
    ["ორშაბათი","ვარჩევთ კვირის კითხვას — რით განსხვავდება ორი ჭიქა?"],
    ["ოთხშაბათი","Instagram · ხელით დამუშავებული კიდის ახლო კადრი და კერამიკოსის ჩანაწერი."],
    ["პარასკევი","Facebook · ერთი სერია, ორი ჭიქა. წყვილის არჩევის მოკლე გზამკვლევი."],
    ["კვირა","ვაჯამებთ გამოხმაურებას და ვარჩევთ მომდევნო თემას."]]},
  {id:"content",label:"პოსტები",question:"ორი ჭიქა ერთი სერიიდან",items:[
    ["Instagram · მონახაზი","„ჭიქის პირს ბოლოს თითებით ვაძლევ ფორმას. თუ ორ ჭიქას გვერდიგვერდ დადგამთ, შეამჩნევთ, რომ ერთი ოდნავ უფრო გაშლილია. ასე ვცნობ ჩემს ნამუშევარსაც.“"],
    ["ვიზუალი","ორი ჭიქა გვერდიგვერდ. გვერდიდან გადაღებულ ფოტოზე კიდეების განსხვავება კარგად ჩანს."],
    ["დამტკიცება","გამოქვეყნებამდე შეგიძლია შეცვალო ტექსტი და მიუთითო სასურველი დრო."]]},
  {id:"results",label:"შედეგები",question:"რას ვაკვირდებით კვირის ბოლოს?",items:[
    ["გამოქვეყნება","აქ ნახავ, რომელი პოსტები გამოქვეყნდა და რას სჭირდება ყურადღება."],
    ["გამოხმაურება","შენახვები, გაზიარებები და სხვა მაჩვენებლები გამოჩნდება მხოლოდ სოციალური ქსელიდან მიღებული მონაცემების მიხედვით."],
    ["შემდეგი ნაბიჯი","თუ ფორმის განსხვავებაზე კითხვები დარჩა, შემდეგ პოსტში ჭიქებს ერთი კუთხით გადავიღებთ."]]},
  {id:"connections",label:"კავშირები",question:"სად გამოჩნდება მასალა?",items:[
    ["Facebook","აირჩიე ბიზნესის გვერდი, რომლის მართვის უფლებაც გაქვს."],
    ["Instagram","დაუკავშირე ბრენდს პროფესიული ანგარიში."],
    ["ნებართვა","სატესტო სივრცეში სოციალური ქსელები არ უკავშირდება. რეალური პოსტი შენი წინასწარი ნებართვის გარეშე არ გამოქვეყნდება."]]},
] as const

function DemoAction({order,action,label}:{order:Order;action:string;label:string}){
  return <form method="post" action="/sandbox/manage">
    <input type="hidden" name="id" value={order.id}/><input type="hidden" name="action" value={action}/>
    <button className="cab-button">{label}</button>
  </form>
}
type Query={tab?:string;plan?:string;period?:string;issue?:string;use?:string}
export default async function Cabinet({searchParams}:{searchParams:Promise<Query>}){
  const query=await searchParams
  const pick=selection(query.plan,query.period)
  const choice=pick?"&plan="+pick.plan+"&period="+pick.period:""
  const research=choice?"/research?"+choice.slice(1):"/research"
  const part=sections.find(v=>v.id===query.tab)
  const tab=part?.id??(query.tab==="subscription"?"subscription":"overview")
  const user=await verified("/cabinet?tab="+tab+choice)
  const pool=getDatabasePool()
  const store=orders()
  const [state,order,pending]=await Promise.all([homeState(pool,user.id),store.read(user.id),visitor().then(v=>getPending(pool,v.browser))])
  const approved=order?.state==="approved"&&active(order)
  const inFlight=order&&active(order)&&!approved
  const current=order&&active(order)?selection(order.plan,order.period):pick
  const payment=current?"/sandbox?plan="+current.plan+"&period="+current.period:"https://unda.pro/social/#pricing"
  const manage="/cabinet?tab=subscription"+choice
  const first=tab==="subscription"?await store.first(user.id):null
  const firstDeadline=first?.checked_at?new Date(first.checked_at.getTime()+30*86400000):null
  const showRefund=first&&firstDeadline&&!first.demo_refund_at&&firstDeadline.getTime()>=Date.now()
  const selected=state.list.find(r=>r.id===query.use)
  const description=current?current.name+" · "+current.price.toLocaleString("fr-FR")+" ₾ "+(current.period==="year"?"წელიწადში":"თვეში"):""
  const status=approved?"სატესტო წვდომა":inFlight?"გადახდა დაუსრულებელია":"უფასო ანგარიში"
  const planPanel=<section className="cab-panel">
    <span className="cab-tag">{current&&!active(order)?"შენი არჩევანი":status}</span>
    <h2>{description||"UNDA Social"}</h2>
    <p>{approved?"სატესტო გადახდა დადასტურებულია. შეგიძლია შეინახო ბრენდის მონახაზი.":inFlight?"წინა შეკვეთის სტატუსს გადავამოწმებთ.":"პირადი კაბინეტი და შენახული კვლევები გამოწერის გარეშეც შენთან რჩება."}</p>
    <div className="cab-actions">{approved?<Link href="/onboarding" className="cab-button">ბრენდის მონახაზი →</Link>:<a className="cab-button" href={payment}>{inFlight?"შეკვეთის ნახვა":current?"სატესტო გადახდაზე გადასვლა":"ტარიფების ნახვა"} ↗</a>}
    {tab!=="subscription"?<Link href={manage}>გამოწერის მართვა</Link>:current&&!active(order)?<a href="https://unda.pro/social/#pricing">ტარიფის შეცვლა</a>:null}</div>
    <p className="cab-help">Flitt-ის გადახდა სატესტოა. თანხა არ ჩამოგეჭრება და რეალური გამოწერა არ დაიწყება.</p>
  </section>
  return <Frame name={user.name||"ანგარიში"} tab={tab} choice={choice}>
    {tab==="overview"?<>
      <div><span className="cab-tag">UNDA Social</span><h1>პირადი კაბინეტი</h1><p>აქ შეგიძლია შეისწავლო ბიზნესი და ნახო, როგორ მუშაობს შენი სოციალური მედიის გუნდი.</p></div>
      {pending&&<Link className="cab-notice" href={research}>ამ ბრაუზერში კვლევა გელოდება. გადახედე და შეინახე →</Link>}
      <section className="cab-focus">
        <span>ჩემი კვლევები</span>
        <h2>{state.remaining?"შეისწავლე ბიზნესი უფასოდ":"შენი კვლევები ერთ სივრცეში"}</h2>
        <p>დამატებითი კვლევები დარჩა <b>{state.remaining} / 2</b> · შენახულია <b>{state.list.length}</b></p>
        <Link href={research} className="cab-button">{state.remaining?"კვლევის დაწყება":"კვლევების ნახვა"} →</Link>
      </section>
      {planPanel}
      <section><h2>დაათვალიერე სამუშაო სივრცე</h2><p>ნახე მაგალითები გამოგონილი სახელოსნოს „თიხას“ მონაცემებით.</p>
        <div className="cab-grid">{sections.map(s=><Link key={s.id} href={"/cabinet?tab="+s.id+choice}><strong>{s.label} ↗</strong><span>{s.question}</span></Link>)}</div>
      </section>
    </>:tab==="subscription"?<>
      <div><span className="cab-tag">UNDA Social</span><h1>გამოწერა</h1></div>
      {query.issue==="stale"&&<p role="alert" className="cab-alert">მოქმედება ვერ შესრულდა. გადაამოწმე შეკვეთის სტატუსი და ვადა.</p>}
      {order?.demo_refund_at&&<p className="cab-notice" role="status">დაბრუნების სიმულაცია დასრულდა. პირადი კაბინეტი და კვლევები შენარჩუნებულია.</p>}
      {order?.demo_expired_at&&!order.demo_refund_at&&<p className="cab-notice">სატესტო პერიოდი დასრულდა.</p>}
      {planPanel}
      {approved&&order&&<section className="cab-panel">
        <h2>განახლების სიმულაცია</h2>
        <p>{order.demo_renew?"სატესტო არჩევანი ჩართულია.":"ავტომატური განახლება გამორთულია."} ამ რეჟიმში მხოლოდ არჩევანი ინახება. ახალი გადახდა არ შესრულდება.</p>
        <DemoAction action={order.demo_renew?"stop":"renew"} order={order} label={order.demo_renew?"ავტომატური განახლების გამორთვა":"სატესტო განახლების ჩართვა"}/>
      </section>}
      <section className="cab-panel"><h2>თანხის დაბრუნების 30-დღიანი გარანტია</h2>
        <p>პირველი რეალური გადახდიდან 30 კალენდარული დღის განმავლობაში შეგიძლია მოითხოვო პირველი თვიური ან წლიური გამოწერის სრული საფასური. ცალკე შეძენილი გრაფიკული კრედიტები გარანტიაში არ შედის.</p>
        {showRefund&&first&&firstDeadline&&<details><summary>გამოწერის გაუქმება და თანხის დაბრუნება</summary>
          <p>ეს სატესტო მოქმედებაა. დასრულდება პირველი სატესტო შეკვეთის წვდომა. შენახული კვლევები დაგრჩება. სიმულაციის ვადა — {firstDeadline.toLocaleString("ka-GE",{timeZone:"Asia/Tbilisi"})}.</p>
          <DemoAction order={first} action="refund" label="სატესტო დაბრუნების დადასტურება"/>
        </details>}
        <a href="https://unda.pro/refunds">გაუქმებისა და დაბრუნების წესები ↗</a>
      </section>
    </>:part?<>
      <div><span className="cab-tag">სამუშაო სივრცე · {part.label}</span><h1>{part.question}</h1></div>
      {part.id==="brand"&&selected&&<section className="cab-panel">
        <span className="cab-tag">არჩეული კვლევა</span><h2>{selected.snapshot.name}</h2>
        {approved?<><p>ქვემოთ მოცემული მონაცემები მხოლოდ შენახვისას შეცვლის ბრენდის არსებულ მონახაზს.</p>
          <BrandDraft key={selected.id} website={selected.snapshot.url} notes={[selected.snapshot.name,selected.snapshot.description,...selected.snapshot.topics].join("\n")}/></>:<p>კვლევა შენახულია. ბრენდის მონახაზში მისი გადატანა შეგიძლია სატესტო გადახდის დადასტურების შემდეგ.</p>}
      </section>}
      <section className="cab-panel">
        <span className="cab-tag">მაგალითი · კერამიკის სახელოსნო „თიხა“</span>
        {part.items.map(([k,v])=><div key={k}><h3>{k}</h3><p>{v}</p></div>)}
        {part.id==="content"&&<a href="https://unda.pro/social/#week">სცადე პოსტის დამტკიცება მაგალითზე ↗</a>}
      </section>
      {approved?<section className="cab-panel"><h2>სატესტო სივრცე</h2><p>სრული AI მუშაობა და გამოქვეყნება ჯერ გამორთულია. შეგიძლია მოამზადო ბრენდის მონახაზი.</p><Link href="/onboarding">მონახაზის გახსნა →</Link></section>:
        <section className="cab-panel"><h2>საკუთარ ბრენდზე მუშაობა</h2><p>ეს ფუნქცია ფასიან პაკეტში შედის. ამ ეტაპზე შეგიძლია სცადო გადახდა და ბრენდის მონახაზის შენახვა რეალური ჩამოჭრის გარეშე.</p><Link href={manage}>პაკეტის არჩევა →</Link></section>}
    </>:null}
  </Frame>
}
