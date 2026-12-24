import Link from "next/link"
import { notFound, redirect } from "next/navigation"
import { currentSession } from "../_server/auth"
import { testingPayments, orders } from "../_server/sandbox"
import { getDatabasePool } from "../_server/database"
import { visitor } from "../_server/visitor"
import { getPending, homeState, type DocumentRow } from "../../lib/preview/store"
import { subscribed } from "../../lib/brand/access"
import { canStartStudy, getFreeStudy } from "../../lib/brand/free-study"
import { recordFriendVisit } from "../../lib/brand/study-metrics"
import { entryPaths } from "../../lib/auth/entry"
import { Frame } from "../cabinet/frame"
import { cookies } from "next/headers"
import { SessionRefresh, SignOutButton } from "../account/account-controls"
import { CabinetDock, CabinetShell } from "../cabinet/theme"
import { cabinetLinks } from "../cabinet/dock-links"
import { ReportFrame } from "./report-frame"
import { StudyForm } from "./controls"
import { StudyView } from "./study-view"
import { hasReportLayout } from "./report-brief"
import "./study.css"
import "./report-reader.css"
import "./short-study.css"
import "./intake.css"

export const dynamic="force-dynamic"
export const metadata={title:"ბრენდის კვლევა — UNDA",robots:{index:false,follow:false}}
const errors:Record<string,string>={
  invalid:"გადაამოწმე ვებსაიტის მისამართი და ბრენდის მონაცემები.",
  confirm:"კვლევის დაწყებამდე დაადასტურე ინფორმაცია.",
  unavailable:"კვლევის დაწყება დროებით შეუძლებელია. შენი უფასო კვლევა შენარჩუნებულია.",
  taken:"ამ საიტისთვის უფასო კვლევა უკვე ჩატარებულია. თუ ეს შენი ბიზნესია, მოგვწერე hello@unda.pro. გაგრძელება ფასიანი ტარიფითაც შეგიძლია.",
  technical:"შენახვისას შეფერხება მოხდა. განაახლე გვერდი და შეამოწმე კვლევის მდგომარეობა.",
  stale:"დროებითი კვლევა ამ ბრაუზერში აღარ იძებნება. გადაამოწმე შენახული შედეგები.",
  busy:"ახლა ბევრი მოთხოვნაა. ცოტა ხანში სცადე ხელახლა. შენი უფასო კვლევა არ დაგიკარგავს."
}
function Previous({row,pending=false}:{row:DocumentRow;pending?:boolean}){
  return <details className="fs-old" open={pending}><summary>{row.domain} · {row.created_at.toLocaleDateString("ka-GE",{timeZone:"Asia/Tbilisi"})}</summary>
    <h3>{row.snapshot.name}</h3><p>{row.snapshot.description}</p>
    <ul>{row.snapshot.topics.map(t=><li key={t}>{t}</li>)}</ul>
    <p><a href={row.snapshot.url} target="_blank" rel="noreferrer">{row.snapshot.url} ↗</a></p>
    {pending&&<form action="/research/action" method="post"><input type="hidden" name="save" value={row.id}/>
      <button className="cab-button">ადრე დაწყებული კვლევის შენახვა</button></form>}
  </details>
}
export default async function Research({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}){
  if(!testingPayments())notFound()
  const args=await searchParams
  const ref=args.via==="friend"
  const url=new URLSearchParams()
  if(typeof args.website==="string")url.set("website",args.website)
  if(ref)url.set("via","friend")
  const {next}=entryPaths("/research?"+url.toString(),true)
  const session=await currentSession()
  if(!session?.user.emailVerified)redirect("/register?next="+encodeURIComponent(next))
  const user=session.user, db=getDatabasePool()
  const v=await visitor()
  if(ref)await recordFriendVisit(db,v,user.id)
  const [paid,study]=await Promise.all([subscribed(db,user.id),getFreeStudy(db,user.id)])
  const archived=!!study?.previous&&args.view==="previous"
  if(paid&&!archived&&(!study?.result||args.view!=="initial"))redirect("/cabinet?tab=brand&library=1#research")
  const [eligible,previous,pending,first]=await Promise.all([
    !study&&!paid&&canStartStudy(db,user.id),homeState(db,user.id),getPending(db,v.browser),orders().first(user.id)
  ])
  const site=new URL(next,"https://app.unda.pro").searchParams.get("website")??""
  const reader=hasReportLayout(study,paid,archived)
  const name=user.name||"ანგარიში"
  const contents=<>
    {!reader&&!eligible&&<div><span className="cab-tag">UNDA Social{!paid&&!first?" · უფასო ტარიფი":""}</span>
      <h1>{study?"ბრენდის კვლევა":"კვლევების არქივი"}</h1>
    </div>}
    {typeof args.issue==="string"&&Object.hasOwn(errors,args.issue)&&<p className="cab-alert" role="alert">{errors[args.issue]}</p>}
    {archived&&<p className="cab-alert">ეს წინა შეფასებაა. მიმდინარე კვლევა ცალკეა შენახული.</p>}
    {!reader&&study?.previous&&<Link className="fs-no-print" href={archived?(paid?"/research?view=initial":"/research"):"/research?view=previous"} prefetch={false}>
      {archived?"← მიმდინარე კვლევაზე დაბრუნება":"წინა შეფასების ნახვა →"}</Link>}
    {study&&!paid&&!first&&!archived&&study.status==="ready"&&study.result&&!study.result.engine&&
      <section className="cab-panel fs-no-print">
        <h2>მიიღე სიღრმისეული კვლევა</h2>
        <p>ამავე ბრენდისთვის უფასოდ შევისწავლით მყიდველს და კონკურენტებს, შევადგენთ სტრატეგიას და დავწერთ ერთ მზა პოსტს. წინა შეფასება შენარჩუნდება.</p>
        <p><strong>{study.name}</strong> · {study.website||study.notes}</p>
        <form action="/research/action" method="post">
          <input type="hidden" name="action" value="upgrade"/><input type="hidden" name="confirm" value="yes"/>
          <button className="cab-button">სიღრმისეული კვლევის დაწყება</button>
        </form>
      </section>}
    {study?<StudyView study={archived&&study.previous?{...study,result:study.previous,status:"ready"}:study} paid={paid} archived={archived} invite={!paid&&!first&&!archived}/>:eligible?<StudyForm website={site}/>:
      <p>ამ ანგარიშით ახალი უფასო კვლევა მიუწვდომელია. <Link href="/cabinet?tab=subscription">გამოწერის მართვა →</Link></p>}
    {!paid&&(previous.list.length>0||pending)&&<section className="cab-panel fs-no-print" id="research">
      <h2>ადრე შენახული კვლევები</h2>
      {pending&&<Previous row={pending} pending/>}
      {previous.list.map(row=><Previous key={row.id} row={row}/>)}
    </section>}
    {!reader&&!eligible&&<Link href={paid?"/cabinet?tab=brand":"/cabinet"} className="fs-no-print">← კაბინეტში დაბრუნება</Link>}
  </>
  if(eligible){
    const mode=(await cookies()).get("unda-theme")?.value
    return <CabinetShell initial={mode==="light"||mode==="dark"?mode:"auto"}
      header={<><Link className="cab-profile" href="/account">{name}</Link><SignOutButton/></>}>
      <div className="cab-public"><main className="cab-main"><SessionRefresh/>{contents}
        <Link className="cab-help" href="/cabinet?tab=subscription">ტარიფების ნახვა →</Link>
      </main></div>
    </CabinetShell>
  }
  return reader?<ReportFrame name={name}>{contents}</ReportFrame>:
    <Frame name={name} tab="brand" paid={paid}>
      <CabinetDock name={name} links={cabinetLinks("brand",paid,"",!!(study?.result||study?.previous))}/>{contents}
    </Frame>
}
