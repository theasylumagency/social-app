import "./presentation.css"
import { randomUUID } from "node:crypto"
import {isPilotUser} from "../../lib/billing/orders"
import { Usage } from "./usage"
import { DraftVisuals } from "./draft-visuals"
import { EditorialHistory } from "./editorial-history"
import { OriginalVideos } from "./original-videos"
import { videoPilot } from "../../infrastructure/postgres/weekly-video-store"
import "./original-videos.css"
import { ReelDirector } from "./reel-director"
import "./usage.css"
import "./reel.css"
import { PaymentHistory } from "./payment-history"
import { isTest,liveGateway } from "../../lib/billing/payments"
import { bankPlans, liveAccount } from "../../lib/billing/plan-checkout"
import { BogPlans } from "./bog-plans"
import "./bog-plans.css"
import { myOffer } from "../../lib/billing/offers"
import { notFound, redirect } from "next/navigation"
import { canStartStudy, getFreeStudy } from "../../lib/brand/free-study"
import { studyAdmin } from "../../lib/brand/study-metrics"
import { StudyStats } from "./study-stats"
import { FreeOverview, StudyView } from "../research/study-view"
import { PrintReport } from "../research/controls"
import "./plan-choice.css"
import "../research/study.css"
import "../research/short-study.css"
import { WeekBoard } from "./week"
import { permittedWeek } from "../../lib/brand/week"
import "./week.css"
import "./discussion.css"
import { CabinetInsights } from "./insights"
import "./insights.css"
import "./research-studio.css"
import {STUDIO_RECEIPT_COOKIE,studioReceipt} from "../../lib/billing/studio-receipt"
import {studioMeta,studioProof} from "../../infrastructure/meta/studio-meta"
import { ResearchStudio } from "./research-studio"
import { studioEnabled } from "../../infrastructure/postgres/studio-access"
import "./strategy.css"
import { ResearchArchive } from "./research-archive"
import Link from "next/link"
import { cookies } from "next/headers"
import { verified,orders } from "../_server/sandbox"
import { getDatabasePool } from "../_server/database"
import { visitor } from "../_server/visitor"
import { brandLimit,personal,selection } from "../../lib/billing/orders"
import { profiles } from "../../lib/billing/workspace"
import { getPending,homeState } from "../../lib/preview/store"
import { Frame } from "./frame"
import { CabinetDock } from "./theme"
import { cabinetLinks } from "./dock-links"
import { subscribed } from "../../lib/brand/access"
import { Subscription,manage,checkout } from "./subscription"
import { ACTIVE_BRAND_COOKIE } from "../_server/active-brand"
import { socialConnectionsAvailable } from "../_server/social-connections"
import { PostgresSocialConnectionsStore } from "../../infrastructure/postgres/social-connections-store"
import { readConnectionAccounts } from "../../application/social-connections/view"
import { currentWeek } from "../../application/dashboard/model"
import { adGrant } from "../../infrastructure/meta/ad-config"
import { adCookie,readAdResult } from "../../infrastructure/web/ad-view"
import { metaPilot } from "../../infrastructure/meta/pilot"
import { instagramConfig, memberPilot } from "../../infrastructure/meta/channel-config"
import { ChannelStore } from "../../infrastructure/postgres/channel-store"
import { ConnectionsClient } from "../workspace/connections-client"
import { BrandSlots, brandEditorMode } from "./brand-slots"
import { BrandForm } from "./brand-form"
import "../workspace/connections.css"
import { Overview } from "./overview"
import { CurrentActions } from "./actions"
import { shift,utcDate,validPeriod } from "../../application/analytics/brand-overview"
import "./overview.css"
import "./briefing.css"
import "./portrait.css"
import "./site-benefit.css"
import "./site-requests.css"
import "./website.css"
import "./ga-report.css"
import { Website } from "./website"
import { currentSession } from "../_server/auth"
import { gaView } from "../../lib/brand/ga-link"

export const metadata={title:"პირადი კაბინეტი — UNDA Social",robots:{index:false,follow:false}}
const titles={usage:"გამოყენება",brand:"ბრენდი",strategy:"სტრატეგია",week:"კვირის გეგმა",content:"პოსტები",results:"შედეგები",connections:"კავშირები",subscription:"გამოწერა",overview:"მიმოხილვა"}
const prompts={week:"რას გეგმავ ამ კვირაში? ჩაინიშნე თემები, არხები და თარიღები.",content:"მოამზადე ამ კვირის პოსტების ტექსტები. ჩანაწერი მხოლოდ შენთვის ინახება."}
const brandLink="/cabinet?tab=brand",connectLink="/cabinet?tab=connections"
function Command({id,action,label,next="brand"}:{id:string;action:string;label:string;next?:string}){
  return <form action="/cabinet/brand" method="post"><input type="hidden" name="id" value={id}/>
    <input type="hidden" name="next" value={next}/><button name="action" value={action} className="cab-tool">{label}</button></form>
}
type Query={adcheck?:string;brands?:string;slots?:string;extra?:string;credit?:string;edit?:string;ga?:string;revision?:string;week?:string;item?:string;library?:string;tab?:string;from?:string;to?:string;plan?:string;period?:string;issue?:string;use?:string;intent?:string;connection?:string;add?:string;saved?:string}
export default async function Cabinet({searchParams}:{searchParams:Promise<Query>}){
  const query=await searchParams
  const pick=selection(query.plan,query.period,query.extra)
  const choice=pick?"&plan="+pick.plan+"&period="+pick.period+(pick.extra?"&extra="+pick.extra:""):""
  const research=choice?"/research?"+choice.slice(1):"/research"
  const tab=typeof query.tab==="string"&&Object.hasOwn(titles,query.tab)?query.tab as keyof typeof titles:"overview"
  const adding=tab==="brand"&&query.add==="1"
  const user=await verified("/cabinet?tab="+tab+choice+(adding?"&add=1":"")+(tab==="connections"?"#website":""))
  const pool=getDatabasePool(),store=orders()
  if(query.tab==="study-stats"){
    if(!studyAdmin(user))notFound()
    const paid=await subscribed(pool,user.id)
    return <Frame name={user.name||"ანგარიში"} paid={paid} tab="account">
      <CabinetDock name={user.name||"ანგარიში"} links={cabinetLinks("account",paid)}/>
      <StudyStats pool={pool} user={user}/><Link href="/account">← პარამეტრები</Link>
    </Frame>
  }
  const [{readAt,current:m,pending,last},all,jar]=await Promise.all([store.account(user.id),profiles(pool,user.id),cookies()])
  const offer=tab==="subscription"||tab==="overview"?await myOffer(pool,user.id):null
  const cardlessPilot=m?.merchant_id==="pilot"
  const live=cardlessPilot?null:await liveAccount(pool,user.id)
  const testing=isTest()
  const personalOffer=live&&offer?.catalog?null:offer
  const study=(!m||tab==="brand"||tab==="overview")?await getFreeStudy(pool,user.id):null
  const freeSection=!m&&(tab==="brand"||tab==="strategy"||tab==="week")?tab:null
  const eligible=!m&&!study&&!!(tab==="subscription"||tab==="overview"||freeSection)&&await canStartStudy(pool,user.id)
  // A new account continues the original action. Keep explicit checkout and payment recovery intact.
  if(eligible&&(freeSection||tab==="overview"&&!pending&&!pick&&!personalOffer&&query.issue!=="bog"))redirect("/research")
  const saved=study?.previous&&!study.result?{...study,result:study.previous,status:"ready" as const}:study
  const sectionView=freeSection&&saved&&(freeSection==="brand"||String(saved.result?.engine)!=="diagnosis")?<>{saved!==study&&<p className="cab-notice">წინა შეფასება · <Link href="/cabinet?tab=overview">მიმდინარე კვლევა →</Link></p>}
    <StudyView study={saved} section={freeSection}/></>:null
  const former=!m&&!!all.length&&(!study||!!await store.first(user.id))
  const list=all.filter(b=>!b.archived), archived=all.filter(b=>b.archived)
  const brand=list.find(b=>b.id===jar.get(ACTIVE_BRAND_COOKIE)?.value)??list[0]
  const bank=live&&tab==="subscription"&&!personalOffer&&!pending?
    await bankPlans(pool,live,list.length,readAt):null
  const bankPlan=pick?.plan??(query.slots==="10"?"agency":query.slots?"studio":"")
  const bankExtra=pick?.extra??(typeof query.slots==="string"&&/^[4-9]$/.test(query.slots)?Number(query.slots)-3:0)
  const limit=m?brandLimit(m):0
  const manager=m?.access_plan==="studio"&&!personal(m)&&!m.refund_requested_at
  const mode=brandEditorMode(adding,list.length,limit)
  const dashboard=!!m&&(tab==="overview"||(tab==="results"&&!!brand))
  const lastDay=shift(utcDate(readAt),-1)
  const range=typeof query.from==="string"&&typeof query.to==="string"&&validPeriod(query.from,query.to,lastDay)
    ?{from:query.from,to:query.to}:{from:shift(lastDay,-6),to:lastDay}
  const pilot=process.env.UNDA_ACCESS_MODE==="closed-beta"&&m&&brand?await memberPilot(pool,user.id,brand.id):null
  const fbQuery=pilot&&pilot.brandId!==metaPilot()?.brandId?"brand="+encodeURIComponent(pilot.brandId):""
  const facebookPath=(tab?:string)=>"/api/meta/trial"+(tab||fbQuery?"?"+[tab?"tab="+tab:"",fbQuery].filter(Boolean).join("&"):"")
  const channelsPath="/api/meta/trial?panel=channels&brand="+encodeURIComponent(pilot?.brandId??"")
  const direct=!!pilot&&pilot.ownerId===user.id&&pilot.brandId===brand?.id
  const choosingPage=tab==="connections"&&!!m&&!!brand&&typeof query.intent==="string"&&!!query.intent
  const headingName=!m&&study?study.name:adding?undefined:brand?.name
  const sample=!m&&!!saved?.result?.short
  const heading=<div><span className="cab-tag">UNDA Social{headingName?" · "+headingName:""}</span><h1>{choosingPage?"ანგარიშის არჩევა":tab==="week"&&sample?"პოსტი და იდეები":titles[tab]}</h1></div>
  const select=(!freeSection||!study)&&list.length>1&&<div className="cab-actions" aria-label="აქტიური ბრენდი">{list.map(b=>b.id===brand?.id?<b key={b.id}>{b.name}</b>:
    <Command key={b.id} id={b.id} action="select" label={b.name} next={tab}/>)}</div>
  const subscribe=!testing?<section className="cab-panel"><h2>აირჩიე პაკეტი</h2>
    <Link className="cab-button" href={manage+choice}>ტარიფების ნახვა →</Link></section>:<section className="cab-panel"><h2>{pending?"გადახდა არ დასრულებულა":pick?pick.name+" · "+pick.price+" ₾ "+(pick.period==="month"?"თვეში":"წელიწადში"):"აირჩიე ტარიფი"}</h2>
    <p>ფასიანი ტარიფით შეძლებ პოსტების მომზადებას, სოციალური ანგარიშების დაკავშირებას და შედეგების ნახვას.</p>
    <div className="cab-actions">{(pending||pick)&&<Link href={pending?"/sandbox?result=1":checkout(pick!)} prefetch={false} className="cab-button">{pending?"შეკვეთის ნახვა":"გადახდაზე გადასვლა"} →</Link>}
    <Link className={pending||pick?"":"cab-button"} href={manage+choice}>ტარიფების ნახვა →</Link></div></section>
  const create=<section className="cab-focus"><span>პირველი ნაბიჯი</span><h2>{tab==="connections"?"რომელი ბრენდის ანგარიშები დავაკავშიროთ?":"დაამატე შენი ბრენდი"}</h2>
    <p>დასაწყისისთვის სახელიც საკმარისია. შემდეგ აირჩიე Facebook-ის გვერდი, Instagram-ის პროფესიული ანგარიში ან LinkedIn-ის პროფილი თუ კომპანიის გვერდი.</p>
    <Link className="cab-button" href={brandLink}>ბრენდის დამატება →</Link></section>
  const dataNeeded=tab==="brand"&&!!m
  const state=dataNeeded?await homeState(pool,user.id):null
  const guest=(tab==="overview"&&!m)||dataNeeded?await getPending(pool,(await visitor()).browser):null
  const selected=state?.list.find(r=>r.id===query.use)
  const editing=mode==="edit"?brand:undefined
  const draft=tab==="brand"&&m&&!all.length?await store.draft(user.id):null
  const accounts=brand&&["connections","overview","results","content","strategy","week"].includes(tab)?
    await readConnectionAccounts(new PostgresSocialConnectionsStore(pool),{ownerId:user.id,brandId:brand.id}):[]
  const connected=accounts.filter(a=>a.connected)
  const igPilot=direct&&pilot&&instagramConfig(pilot)?pilot:null
  const metaSession=(direct&&(tab==="brand"||tab==="connections"))||(igPilot&&(dashboard||tab==="content"))?await currentSession():null
  const sessionId=metaSession?.user.id===user.id?metaSession.session.id:null
  const facebook=direct&&pilot?{name:pilot.connectedPage?.name??"",href:facebookPath(),
    ...(tab==="connections"&&sessionId&&!pilot.connectedPage&&!choosingPage?{
      csrf:studioProof({ownerId:user.id,brandId:pilot.brandId,sessionId,review:false},pilot.key,"facebook",pilot.pageId,"connections")
    }:{})}:null
  const grant=direct&&pilot&&sessionId&&tab==="connections"&&!choosingPage?adGrant(pilot,sessionId):null
  const ads=grant&&pilot&&sessionId?{...grant,check:query.adcheck==="expired"?{kind:"expired" as const}:
    readAdResult(pilot,sessionId,jar.get(adCookie)?.value)}:null
  const studioGrant=tab==="brand"&&direct&&pilot&&sessionId&&editing?.id===pilot.brandId?studioMeta(pilot,sessionId):null
  const receipt=tab==="brand"&&query.from==="payment"&&m&&editing?await studioReceipt(pool,user.id,editing.id,m,jar.get(STUDIO_RECEIPT_COOKIE)?.value):null
  const directIg=igPilot&&sessionId?await new ChannelStore(pool,igPilot.key,{
    ownerId:user.id,brandId:igPilot.brandId,sessionId,review:false
  }).connection():null
  const username=igPilot?.instagram?.username??(igPilot?.selectable?"":"unda_pro")
  const igConnected=!!directIg&&!!igPilot&&directIg.account.pageId===igPilot.pageId&&
    directIg.account.username.toLowerCase()===username.toLowerCase()&&(!igPilot.instagram||directIg.account.id===igPilot.instagram.id)
  const instagram=igPilot?{username,connected:igConnected,href:channelsPath+"#instagram"}:null
  const notes=brand&&Object.hasOwn(prompts,tab)?(await pool.query<{period:string;body:string;visuals:string[]}>(`SELECT n.period,n.body,n.visuals FROM brand_work_notes n JOIN brands b ON b.id=n.brand_id JOIN workspaces w ON w.id=b.workspace_id
    WHERE w.owner_user_id=$1 AND n.brand_id=$2 AND n.section=$3 ORDER BY n.period DESC LIMIT 14`,[user.id,brand.id,tab])).rows:[]
  const now=new Date(),week=currentWeek(now),period=week
  const start=typeof query.week==="string"&&permittedWeek(query.week,now)?query.week:week
  const weeklyPost=query.week===start&&start>=week&&typeof query.item==="string"&&/^(0|[1-9][0-9]*)$/.test(query.item)&&Number.isSafeInteger(Number(query.item))?Number(query.item):null
  const activeNetworks=new Set(connected.map(a=>a.channel))
  if(facebook?.name)activeNetworks.add("facebook")
  if(igConnected)activeNetworks.add("instagram")
  const ready=socialConnectionsAvailable()
  const ga=brand?.website&&(dashboard||tab==="brand"||tab==="connections")?
    await gaView(pool,{owner:user.id,session:(await currentSession())?.session.id??""},brand.id,brand.website,
      tab==="connections"&&!!m&&jar.has("unda-ga-pick")):{link:null,pending:null}
  return <Frame name={user.name||"ანგარიში"} tab={tab} choice={choice} paid={!!m}>
    <CabinetDock name={user.name||"ანგარიში"} links={cabinetLinks(tab,!!m,choice,!!saved?.result,sample)}/>
    {tab!=="usage"&&tab!=="subscription"&&!dashboard&&!(tab==="brand"&&m&&editing)&&heading}
    {tab!=="usage"&&tab!=="subscription"&&!dashboard&&tab!=="overview"&&!choosingPage&&!adding&&select}
    {tab!=="subscription"&&query.saved==="1"&&<p role="status" className="cab-notice">ცვლილება შენახულია.</p>}
    {query.issue==="bog"&&<p className="cab-alert" role="alert">გადახდის სტატუსი ვერ გადავამოწმეთ. სანამ ხელახლა გადაიხდი, შეამოწმე შეთავაზება ან მოგვწერე hello@unda.pro-ზე.</p>}
    {query.issue==="research"&&<p role="alert" className="cab-alert">ბრენდი შენახულია. კვლევა ვერ დავიწყეთ. შეამოწმე მისამართი ან აღწერა და სცადე ხელახლა.</p>}
    {query.issue==="description"&&<p role="alert" className="cab-alert">კვლევის დასაწყებად ჩაწერე საიტის მისამართი ან აღწერე ბიზნესი მინიმუმ 40 სიმბოლოთი.</p>}
    {query.issue==="website"&&<p role="alert" className="cab-alert">შეამოწმე ვებსაიტის მისამართი. შეგიძლია მიუთითო მხოლოდ დომენი, მაგალითად example.com.</p>}
    {query.issue==="create"&&mode!=="full"&&<p className="cab-alert" role="alert">ბრენდი ვერ დაემატა. გადაამოწმე მონაცემები და ხელახლა სცადე.</p>}
    {query.issue==="brand"&&<p className="cab-alert" role="alert">ცვლილება ვერ შეინახა. შეამოწმე მონაცემები და ტარიფის ლიმიტი. არქივში გადატანამდე გათიშე აქტიური კავშირები და დაასრულე დაწყებული დაკავშირება.</p>}
    {tab==="usage"?<Usage userId={user.id} pool={pool} credit={typeof query.credit==="string"?query.credit:""}/>:
     tab==="subscription"?bank?<BogPlans key={bankPlan+":"+bankExtra+":"+query.period} actor={user.id}
       brand={brand?.name||study?.name||""} plan={bankPlan} period={bank.activePeriod??(query.period==="year"?"year":"month")}
       available={!!liveGateway()} extra={bankExtra} choices={bank.choices} discount={bank.discount} pending={bank.pending} active={bank.active}
       issue={typeof query.issue==="string"?query.issue:""}/>:
       personalOffer?null:!testing&&!cardlessPilot?<section className="cab-panel"><p role="status">{m&&!personal(m)?
         "სატესტო პაკეტი მოქმედებს "+m.cycle_end.toLocaleDateString("ka-GE",{timeZone:"Asia/Tbilisi"})+"-მდე. თანხა არ ჩამოგეჭრება. ვადის გასვლის შემდეგ შეძლებ ფასიანი პაკეტის შეძენას.":
         !live?"გადახდა დროებით მიუწვდომელია.":"გადახდის სტატუსს ვამოწმებთ. ახალი შეკვეთა არ შეიქმნება."}</p>
       <a href={manage}>სტატუსის შემოწმება</a></section>:<Subscription pilotActor={isPilotUser(user.email)?user.id:""} hasStudy={!!study} canStartStudy={eligible} readAt={readAt} current={m} last={last} pending={pending} first={await store.first(user.id)} count={list.length} query={query} pick={pick}/>:
     dashboard?<Overview gaHost={ga.link?.host??""} key={[brand?.id,tab,range.from,range.to].join("/")} brandId={brand?.id??""} brandName={brand?.name??""}
       accounts={[...activeNetworks]} last={lastDay} initial={range} details={tab==="results"}>
       {select}
       {tab==="overview"&&<BrandSlots membership={m} count={list.length} tab="overview"/>}
       {facebook?.name&&tab==="results"&&<div className="cab-actions"><a className="cab-button" href={facebookPath("results")}>Facebook-ზე გამოქვეყნებული პოსტების შედეგები →</a><a className="cab-button" href={channelsPath}>Instagram-ისა და რილსების შედეგები →</a></div>}
       {tab==="overview"&&brand&&<CurrentActions owner={user.id} brand={brand.id} week={week}
         study={study?.brandId===brand.id?study:null} brandName={brand.name} notes={brand.notes??""} website={brand.website??""}/>}
     </Overview>:
     tab==="overview"?<>
      {guest&&<Link className="cab-notice" href={research}>კვლევა გელოდება. გადახედე და შეინახე →</Link>}
      <FreeOverview study={study} eligible={eligible}/>
      {(pending||pick)&&subscribe}
      {eligible&&<Link href="/research">ბრენდის უფასო კვლევა →</Link>}
      {study?.status==="running"&&!study.website&&query.from==="no-site"&&
        <details className="fs-detail">
          <summary>თუ ვებსაიტის შექმნას გეგმავ</summary>
          <p>Single-ის წლიური საფასურის წინასწარ გადახდისას ერთ საინფორმაციო ვებსაიტს შეგიქმნით და ანალიტიკას გაგიმართავთ. საიტზე წარვადგენთ შენს საქმიანობას და დავამატებთ საკონტაქტო ფორმას. საიტი შენ გეკუთვნის. წლიური გამოწერის ვადით ჰოსტინგს ჩვენ ვფარავთ. დომენის საფასურს ცალკე იხდი. ონლაინმაღაზია და ჯავშნების სისტემა ცალკე ფასდება.</p>
          <Link href="/cabinet?tab=subscription&period=year#plans">წლიური ტარიფის პირობები →</Link>
        </details>}
    </>:freeSection&&freeSection!=="brand"&&sectionView?sectionView:tab==="brand"?<>
      {sectionView}
      {m&&editing&&!selected&&<ResearchStudio key={"studio-"+editing.id} inline brandName={editing.name} brandId={editing.id}
        meta={studioGrant} linkedin={ready} receipt={receipt} outcome={typeof query.connection==="string"?query.connection:""} tab="brand" enabled={studioEnabled()} video={videoPilot(user.id)}/>}
      {m&&editing&&study?.result&&study.brandId===editing.id&&<Link href="/research?view=initial" prefetch={false}>ბრენდის პირველი კვლევა →</Link>}
      {m&&mode!=="full"&&<details key={(editing?.id??"new")+(selected?.id??"")} className="portrait-fold" id="profile" open={!editing||!!selected||!!query.issue||query.edit==="1"}>
        <summary>{editing?"პროფილის რედაქტირება":"ახალი ბრენდი"}</summary>
        <section className="cab-panel">
        <div className="cab-actions"><h2>{editing?"ბრენდის პროფილი":"ახალი ბრენდი"}</h2>
        {!editing&&brand&&<Link href={brandLink}>გაუქმება</Link>}</div>
        {selected&&<p>კვლევის მონაცემები შევსებულია. შენახვამდე გადაამოწმე ბრენდი. შენახვისას პროფილში არსებული სახელი, ვებსაიტი და აღწერა ამ მონაცემებით შეიცვლება.</p>}
        <BrandForm creating={!editing} linked={!!ga.link} initialState={editing?.site_state??"unknown"} key={(editing?.id??"new")+(selected?.id??"")} website={selected?.snapshot.url??editing?.website??draft?.website??""}
          actions={<>
          <label>რას აკეთებს ბრენდი და ვისთვის? · სურვილისამებრ<textarea name="notes" rows={4} maxLength={1400} defaultValue={selected?[selected.snapshot.name,selected.snapshot.description,...selected.snapshot.topics].join("\n").slice(0,1400):editing?.notes??draft?.notes??""}/></label>
          <div className="cab-actions"><button className="cab-button" name="next" value="brand">{editing?"შენახვა":"ბრენდის დამატება →"}</button>
          </div>
          </>}>
          {!editing&&<input name="creation" type="hidden" value={randomUUID()}/>}
          <input name="id" type="hidden" value={editing?.id??""}/><input name="action" type="hidden" value="save"/>
          <label>ბრენდის სახელი<input name="name" required maxLength={100} defaultValue={editing?.name??selected?.snapshot.name.slice(0,100)??""}/></label>
        </BrandForm>
        {!!state?.list.length&&<Link href={brandLink+"&library=1"+(!editing?"&add=1":"")+"#research"}>შენახული კვლევიდან შევსება →</Link>}
      </section></details>}
      {m&&mode==="full"&&<BrandSlots membership={m} count={list.length} tab="brand" bank={!!live&&m.merchant_id==="bog"} adding={adding} pending={!!pending}/>}
      {m&&mode!=="full"&&state&&(state.list.length>0||guest)&&<ResearchArchive list={state.list} guest={guest??undefined} open={query.library==="1"} add={!editing} error={query.issue==="claim"}/>}
      {!m&&!sectionView&&subscribe}
      {!!all.length&&(m||former)&&<details id="my-brands" className="portrait-fold" open={!m||query.saved==="1"||query.brands==="1"}><summary>ჩემი ბრენდები · {list.length}{m?" / "+limit:""}</summary><section className="cab-panel">
        {m&&mode!=="full"&&<BrandSlots membership={m} count={list.length} tab="brand" bank={!!live&&m.merchant_id==="bog"} adding={adding} pending={!!pending}/>}
        {manager&&<p>არქივში გადატანა ადგილს ათავისუფლებს და ისტორია შენარჩუნდება. საფასურის შესამცირებლად <Link href={manage+"#manager-seats"}>მართე დამატებითი ადგილები</Link>.</p>}
        {list.map(b=><div className="cab-row" key={b.id}><strong>{b.name}</strong><details><summary>არქივში გადატანა</summary><p>მონაცემები შენარჩუნდება. აღდგენას თავისუფალი ადგილის შემთხვევაში შეძლებ.</p><Command id={b.id} action="archive" label="დადასტურება"/></details></div>)}
        {archived.map(b=><div className="cab-row" key={b.id}><span>{b.name} · არქივი</span>{list.length<limit&&<Command id={b.id} action="restore" label="აღდგენა"/>}</div>)}
        <Link href={manage}>ტარიფის მართვა →</Link></section></details>}
    </>:tab==="connections"&&brand&&(m||connected.length>0||ga.link)?<>
      <ConnectionsClient ads={ads} directFacebook={facebook} directInstagram={instagram} key={brand.id+query.intent+query.connection} brandId={brand.id} brandName={brand.name} home={connectLink} accounts={connected} available={ready} canStart={!!m} intentId={m&&typeof query.intent==="string"?query.intent:""} outcome={typeof query.connection==="string"?query.connection:""}/>
      {!choosingPage&&m&&<div className="cab-actions"><Link className="cab-button" prefetch={false} href="/cabinet?tab=brand">ბრენდის კვლევა →</Link></div>}
      {!choosingPage&&(m||ga.link)&&<Website pool={pool} owner={user.id} brand={brand} m={m} access={ga}
        result={typeof query.ga==="string"?query.ga:""} siteError={query.issue==="site"} last={lastDay}/>}
      {!m&&subscribe}
    </>:!m?subscribe:!brand?create:tab==="week"&&start<week?
      <WeekBoard key={brand.id+start} brandId={brand.id} name={brand.name} start={start} note={notes.find(n=>n.period===week)?.body??""}/>:
     tab==="content"&&activeNetworks.size>0?<section className="cab-panel">
      {facebook?.name&&<div className="cab-actions"><a className="cab-button" href={facebookPath("posts")}>Facebook-ის პოსტის მომზადება →</a><a className="cab-button" href={channelsPath}>Instagram-ის პოსტი ან Facebook Reel →</a></div>}
      {weeklyPost!==null?<WeekBoard key={brand.id+start+weeklyPost} revision={typeof query.revision==="string"?query.revision:""} brandId={brand.id} name={brand.name} start={start} item={weeklyPost}/>:
        videoPilot(user.id)&&<OriginalVideos key={brand.id+"-videos"} brand={brand.id} mode="posts"/>}
      <h2>კვირის დასაწყისი · {week}</h2>
      <form key={brand.id+tab} className="cab-editor" method="post" action="/cabinet/brand">
        <input type="hidden" name="id" value={brand.id}/><input type="hidden" name="action" value={tab}/>
        <label>{prompts[tab]}<textarea id="weekly-copy" rows={8} name="body" maxLength={8000} required defaultValue={notes.find(n=>n.period===period)?.body??""}/></label>
        <DraftVisuals key={brand.id} brand={brand.id} name={brand.name} attached={notes.find(n=>n.period===period)?.visuals??[]}/>
        <details><summary>ცვლილების მიზეზი · სურვილისამებრ</summary>
          <label>რას ცვლი და რატომ?<textarea name="revision_reason" maxLength={500} rows={2} placeholder="მაგალითად, პირველივე წინადადებაში პასუხი ჩანდა და მოულოდნელობა იკარგებოდა."/></label>
        </details>
        <div><button className="cab-button">შენახვა</button></div>
      </form>
      <ReelDirector key={brand.id} brand={brand.id} concept={notes.find(n=>n.period===period)?.body??""} attached={notes.find(n=>n.period===period)?.visuals??[]}/>
      {m&&<EditorialHistory pool={pool} owner={user.id} brand={brand.id}/>}
      {notes.filter(n=>n.period!==period).map(n=><details key={n.period}><summary>{n.period}</summary><p style={{whiteSpace:"pre-wrap"}}>{n.body}</p>{n.visuals.map((id,i)=><a key={id} href={"/cabinet/brand?visual=asset&id="+id} target="_blank" rel="noopener noreferrer">ვიზუალი {i+1} ↗ </a>)}</details>)}
    </section>:null}
    {m&&brand&&(tab==="strategy"||tab==="week"&&start>=week||tab==="content")&&
      <ResearchStudio key={"studio-"+brand.id} inline brandName={brand.name} brandId={brand.id} tab={tab} enabled={studioEnabled()}/>}
    {m&&brand&&activeNetworks.size>0&&(tab==="strategy"||tab==="week"&&start>=week)&&
      <CabinetInsights key={brand.id+tab} brandId={brand.id} owner={user.id} pool={pool} week={tab==="week"?start:week} strategy={tab==="strategy"}/>}
    {personalOffer&&(!m||personalOffer.status!=="active"||tab==="subscription")&&
      <section className="cab-focus"><span>პერსონალური შეთავაზება</span>
        <h2>{selection(personalOffer.plan,"month")?.name} · {personalOffer.amount?(personalOffer.amount/100).toLocaleString("ka-GE")+" ₾":"უფასო"}</h2>
        <p>{personalOffer.duration} {personalOffer.unit==="months"?"თვე":"დღე"} · ავტომატური განახლების გარეშე</p>
        {tab==="subscription"&&m&&<BrandSlots membership={m} count={list.length} tab="subscription"/>}
        {personalOffer.endsAt&&<p>წვდომა მოქმედებს {personalOffer.endsAt.toLocaleString("ka-GE",{timeZone:"Asia/Tbilisi"})}-მდე</p>}
        <div className="cab-actions"><a className="cab-button" href={"/offer/"+personalOffer.code}>{personalOffer.status==="approved"?"გადახდაზე გადასვლა":"შეთავაზების ნახვა"} →</a>
        {personalOffer.amount>0&&personalOffer.startsAt&&<a href="/refunds">თანხის დაბრუნების წესები</a>}</div>
        {personalOffer.amount>0&&personalOffer.startsAt&&<p>დაბრუნების მოთხოვნა გამოგვიგზავნე შენი ანგარიშის ელფოსტიდან <a href="mailto:hello@unda.pro">hello@unda.pro</a>-ზე.</p>}
      </section>}
    {tab==="subscription"&&<PaymentHistory owner={user.id} pool={pool}/>}
    {m&&brand&&["strategy","week"].includes(tab)&&<PrintReport/>}
  </Frame>
}
