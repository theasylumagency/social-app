import Link from "next/link"
import { cookies } from "next/headers"
import { verified,orders } from "../_server/sandbox"
import { getDatabasePool } from "../_server/database"
import { visitor } from "../_server/visitor"
import { capacity,selection } from "../../lib/billing/orders"
import { profiles } from "../../lib/billing/workspace"
import { getPending,homeState } from "../../lib/preview/store"
import { Frame } from "./frame"
import { Subscription,manage,checkout } from "./subscription"
import { ACTIVE_BRAND_COOKIE } from "../_server/active-brand"
import { socialConnectionsAvailable } from "../_server/social-connections"
import { PostgresSocialConnectionsStore } from "../../infrastructure/postgres/social-connections-store"
import { readConnectionAccounts } from "../../application/social-connections/view"
import { currentWeek } from "../../application/dashboard/model"
import { ConnectionsClient } from "../workspace/connections-client"
import { BrandForm } from "./brand-form"
import "../workspace/connections.css"

export const metadata={title:"პირადი კაბინეტი — UNDA Social",robots:{index:false,follow:false}}
const titles={brand:"ბრენდი",strategy:"სტრატეგია",week:"კვირის გეგმა",content:"პოსტები",results:"შედეგები",connections:"კავშირები",subscription:"გამოწერა",overview:"პირადი კაბინეტი"}
const prompts={strategy:"ვის გინდა ესაუბრო და რას უნდა მიაღწიოს ბრენდმა?",week:"რას გეგმავ ამ კვირაში? ჩაინიშნე თემები, არხები და თარიღები.",content:"მოამზადე ამ კვირის პოსტების ტექსტები. ჩანაწერი მხოლოდ შენთვის ინახება."}
const brandLink="/cabinet?tab=brand", connectLink="/cabinet?tab=connections"
function Command({id,action,label,next="brand"}:{id:string;action:string;label:string;next?:string}){
  return <form action="/cabinet/brand" method="post"><input type="hidden" name="id" value={id}/>
    <input type="hidden" name="next" value={next}/><button name="action" value={action} className="cab-tool">{label}</button></form>
}
type Query={tab?:string;plan?:string;period?:string;issue?:string;use?:string;intent?:string;connection?:string;add?:string;saved?:string}
export default async function Cabinet({searchParams}:{searchParams:Promise<Query>}){
  const query=await searchParams
  const pick=selection(query.plan,query.period)
  const choice=pick?"&plan="+pick.plan+"&period="+pick.period:""
  const research=choice?"/research?"+choice.slice(1):"/research"
  const tab=typeof query.tab==="string"&&Object.hasOwn(titles,query.tab)?query.tab as keyof typeof titles:"overview"
  const user=await verified("/cabinet?tab="+tab+choice)
  const pool=getDatabasePool(),store=orders()
  const [{readAt,current:m,pending,last},all,jar]=await Promise.all([store.account(user.id),profiles(pool,user.id),cookies()])
  const list=all.filter(b=>!b.archived), archived=all.filter(b=>b.archived)
  const brand=list.find(b=>b.id===jar.get(ACTIVE_BRAND_COOKIE)?.value)??list[0]
  const limit=m?Math.min(capacity(m.access_plan),capacity(m.next_plan??m.access_plan)):0
  const plan=m&&selection(m.access_plan,m.access_period)
  const choosingPage=tab==="connections"&&!!m&&!!brand&&typeof query.intent==="string"&&!!query.intent
  const heading=<div><span className="cab-tag">UNDA Social{brand?" · "+brand.name:""}</span><h1>{choosingPage?"Facebook გვერდის არჩევა":titles[tab]}</h1></div>
  const select=list.length>1&&<div className="cab-actions" aria-label="აქტიური ბრენდი">{list.map(b=>b.id===brand?.id?<b key={b.id}>{b.name}</b>:
    <Command key={b.id} id={b.id} action="select" label={b.name} next={tab}/>)}</div>
  const subscribe=<section className="cab-panel"><h2>{pending?"გადახდა არ დასრულებულა":pick?pick.name+" · "+pick.price+" ₾ "+(pick.period==="month"?"თვეში":"წელიწადში"):"აირჩიე ტარიფი"}</h2>
    <p>ბრენდთან მუშაობისა და სოციალური ანგარიშების დასაკავშირებლად დაადასტურე სატესტო გადახდა. თანხა არ ჩამოგეჭრება.</p>
    <div className="cab-actions">{(pending||pick)&&<Link href={pending?"/sandbox?result=1":checkout(pick!)} prefetch={false} className="cab-button">{pending?"შეკვეთის ნახვა":"გადახდაზე გადასვლა"} →</Link>}
    <Link className={pending||pick?"":"cab-button"} href={manage+choice}>ტარიფების ნახვა →</Link></div></section>
  const create=<section className="cab-focus"><span>პირველი ნაბიჯი</span><h2>{tab==="connections"?"რომელი ბრენდის ანგარიშები დავაკავშიროთ?":"დაამატე შენი ბრენდი"}</h2>
    <p>დასაწყისისთვის სახელიც საკმარისია. შემდეგ აირჩიე Facebook გვერდი ან Instagram-ის პროფესიული ანგარიში.</p>
    <Link className="cab-button" href={brandLink}>ბრენდის დამატება →</Link></section>
  const dataNeeded=tab==="overview"||tab==="brand"
  const state=dataNeeded?await homeState(pool,user.id):null
  const guest=tab==="overview"?await getPending(pool,(await visitor()).browser):null
  const selected=state?.list.find(r=>r.id===query.use)
  const editing=query.add==="1"&&list.length<limit?undefined:brand
  const draft=tab==="brand"&&m&&!all.length?await store.draft(user.id):null
  const accounts=brand&&["connections","overview","results"].includes(tab)?
    await readConnectionAccounts(new PostgresSocialConnectionsStore(pool),{ownerId:user.id,brandId:brand.id}):[]
  const connected=accounts.filter(a=>a.connected)
  const notes=brand&&Object.hasOwn(prompts,tab)?(await pool.query<{period:string;body:string}>(`SELECT n.period,n.body FROM brand_work_notes n JOIN brands b ON b.id=n.brand_id JOIN workspaces w ON w.id=b.workspace_id
    WHERE w.owner_user_id=$1 AND n.brand_id=$2 AND n.section=$3 ORDER BY n.period DESC LIMIT 14`,[user.id,brand.id,tab])).rows:[]
  const week=currentWeek(),period=tab==="strategy"?"all":week
  const ready=socialConnectionsAvailable()
  return <Frame name={user.name||"ანგარიში"} tab={tab} choice={choice}>
    {tab!=="subscription"&&heading}
    {tab!=="subscription"&&tab!=="overview"&&!choosingPage&&select}
    {tab!=="subscription"&&query.saved==="1"&&<p role="status" className="cab-notice">ცვლილება შენახულია.</p>}
    {query.issue==="website"&&<p role="alert" className="cab-alert">შეამოწმე ვებსაიტის მისამართი. შეგიძლია მიუთითო მხოლოდ დომენი, მაგალითად example.com.</p>}
    {query.issue==="brand"&&<p className="cab-alert" role="alert">ცვლილება ვერ შეინახა. შეამოწმე მონაცემები და ტარიფის ლიმიტი. არქივში გადატანამდე გათიშე აქტიური კავშირები და დაასრულე დაწყებული დაკავშირება.</p>}
    {tab==="subscription"?<Subscription readAt={readAt} current={m} last={last} pending={pending} first={await store.first(user.id)} count={list.length} query={query} pick={pick}/>:
     tab==="overview"?<>
      {guest&&<Link className="cab-notice" href={research}>კვლევა გელოდება. გადახედე და შეინახე →</Link>}
      {m&&plan?(brand?<><section className="cab-focus"><span>აქტიური ბრენდი · {plan.name}</span><h2>{brand.name}</h2>
        <p>{connected.length?"დაკავშირებული ანგარიშები · "+connected.map(a=>a.name).join(", "):"დააკავშირე Facebook გვერდი ან Instagram-ის პროფესიული ანგარიში."}</p>
        <Link href={connectLink} className="cab-button">{connected.length?"კავშირების მართვა":"ანგარიშის დაკავშირება"} →</Link></section>
        <div className="cab-grid">{(["brand","strategy","week","content","results","subscription"] as const).map(s=><Link key={s} href={"/cabinet?tab="+s}><strong>{titles[s]} →</strong></Link>)}</div></>:create):null}
      {state&&<section className={m?"cab-panel":"cab-focus"}><span>ჩემი კვლევები</span><h2>{state.remaining?"შეისწავლე ბიზნესი უფასოდ":"შენახული კვლევები"}</h2>
        <p>დამატებითი კვლევები დარჩა <b>{state.remaining} / 2</b> · შენახულია <b>{state.list.length}</b></p>
        <Link href={research} className="cab-button">{state.remaining?"კვლევის დაწყება":"კვლევების ნახვა"} →</Link></section>}
      {!m&&subscribe}
    </>:tab==="brand"?<>
      {m&&<section className="cab-panel">
        <div className="cab-actions"><h2>{editing?"ბრენდის პროფილი":"ახალი ბრენდი"}</h2>
        {editing&&list.length<limit&&<Link href={brandLink+"&add=1"}>+ ბრენდის დამატება</Link>}
        {!editing&&brand&&<Link href={brandLink}>გაუქმება</Link>}</div>
        {selected&&<p>კვლევის მონაცემები შევსებულია. შენახვამდე გადაამოწმე, რომ სწორ ბრენდს არედაქტირებ.</p>}
        <BrandForm key={(editing?.id??"new")+(selected?.id??"")} website={selected?.snapshot.url??editing?.website??draft?.website??""}
          actions={<>
          <label>რას აკეთებს ბრენდი და ვისთვის? · სურვილისამებრ<textarea name="notes" rows={4} maxLength={1400} defaultValue={selected?[selected.snapshot.name,selected.snapshot.description,...selected.snapshot.topics].join("\n").slice(0,1400):editing?.notes??draft?.notes??""}/></label>
          <div className="cab-actions"><button className="cab-button" name="next" value={editing?"brand":"connections"}>{editing?"შენახვა":"შენახვა და კავშირებზე გადასვლა →"}</button>
          {editing&&<Link href={connectLink}>კავშირები →</Link>}</div>
          </>}>
          <input name="id" type="hidden" value={editing?.id??""}/><input name="action" type="hidden" value="save"/>
          <label>ბრენდის სახელი<input name="name" required maxLength={100} defaultValue={editing?.name??selected?.snapshot.name.slice(0,100)??""}/></label>
        </BrandForm>
        {!!state?.list.length&&<Link href={research}>შენახული კვლევიდან შევსება →</Link>}
      </section>}
      {!m&&subscribe}
      {!!all.length&&<section className="cab-panel"><h2>ჩემი ბრენდები · {list.length}{m?" / "+limit:""}</h2>
        {list.map(b=><div className="cab-row" key={b.id}><strong>{b.name}</strong><details><summary>არქივში გადატანა</summary><p>მონაცემები შენარჩუნდება. აღდგენას თავისუფალი ადგილის შემთხვევაში შეძლებ.</p><Command id={b.id} action="archive" label="დადასტურება"/></details></div>)}
        {archived.map(b=><div className="cab-row" key={b.id}><span>{b.name} · არქივი</span>{list.length<limit&&<Command id={b.id} action="restore" label="აღდგენა"/>}</div>)}
        <Link href={manage}>ტარიფის მართვა →</Link></section>}
    </>:tab==="connections"&&brand&&(m||connected.length>0)?<>
      <ConnectionsClient key={brand.id+query.intent+query.connection} brandId={brand.id} brandName={brand.name} home={connectLink} accounts={connected} available={ready} canStart={!!m} intentId={m&&typeof query.intent==="string"?query.intent:""} outcome={typeof query.connection==="string"?query.connection:""}/>
      {!m&&subscribe}
    </>:!m?subscribe:!brand?create:tab==="results"?<section className="cab-panel">
      <h2>შედეგები ჯერ არ არის</h2><p>{connected.length?"დაკავშირებული ანგარიშები · "+connected.map(a=>a.name).join(", ")+". სტატისტიკის მიღება ჯერ არ ჩართულა.":"სტატისტიკის მისაღებად ჯერ სოციალური ანგარიში დააკავშირე."}</p>
      <Link href={connectLink}>კავშირების მართვა →</Link></section>:tab!=="connections"?<section className="cab-panel">
      <h2>{tab==="strategy"?brand.name:"კვირის დასაწყისი · "+week}</h2>
      <form key={brand.id+tab} className="cab-editor" method="post" action="/cabinet/brand">
        <input type="hidden" name="id" value={brand.id}/><input type="hidden" name="action" value={tab}/>
        <label>{prompts[tab]}<textarea rows={8} name="body" maxLength={8000} required defaultValue={notes.find(n=>n.period===period)?.body??""}/></label>
        <button className="cab-button">შენახვა</button>
      </form>
      {notes.filter(n=>n.period!==period).map(n=><details key={n.period}><summary>{n.period}</summary><p style={{whiteSpace:"pre-wrap"}}>{n.body}</p></details>)}
    </section>:null}
  </Frame>
}
