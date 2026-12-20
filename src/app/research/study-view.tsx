import Link from "next/link"
import type { FreeStudy } from "../../lib/brand/free-study"
import { shift } from "../../application/analytics/brand-overview"
import { priorities, networks, measures, shortDate } from "../../lib/brand/strategy"
import { formats } from "../../lib/brand/week"
import { Invite, PrintReport, Retry, Waiting } from "./controls"

const prefix="/cabinet?tab=subscription"
const day=(d:string)=>new Intl.DateTimeFormat("ka-GE",{weekday:"long",day:"numeric",month:"long",timeZone:"Asia/Tbilisi"}).format(new Date(d+"T00:00:00Z"))

export function FreeOverview({study,eligible}:{study:FreeStudy|null;eligible:boolean}){
  if(!study)return eligible?<section className="cab-focus">
    <span>უფასო ტარიფი · 1 ბრენდი</span>
    <h2>დავიწყოთ შენი ბიზნესის გაცნობით</h2>
    <p>მიუთითე ვებსაიტი ან მოკლედ აღწერე შენი საქმიანობა. მიიღებ ბრენდის პირველად შეფასებას, სტრატეგიას და პირველი კვირის გეგმას.</p>
    <Link className="cab-button" href="/research" prefetch={false}>დაიწყე უფასო კვლევა →</Link>
    <span>საბანკო ბარათი საჭირო არ არის.</span>
  </section>:<section className="cab-panel">
    <h2>შენი სამუშაო სივრცე</h2>
    <p>შენახული შედეგები შეგიძლია ნებისმიერ დროს ნახო. ბრენდზე მუშაობის გასაგრძელებლად განაახლე გამოწერა.</p>
    <div className="cab-actions"><Link href="/research">ჩემი კვლევები →</Link><Link href={prefix}>გამოწერის მართვა →</Link></div>
  </section>
  if(study.status==="running")return <Waiting/>
  if(!study.result)return <section className="cab-panel"><h2>კვლევა შესასრულებელია</h2>
    <p>კვლევა შეჩერდა. ამავე ბრენდზე გაგრძელება უფასოდ შეგიძლია.</p>
    <Link href="/research" className="cab-button">კვლევის გაგრძელება →</Link></section>
  const {result:r}=study
  return <>
    <section className="cab-focus"><span>ბრენდის პირველადი დიაგნოსტიკა · შენახულია</span>
      <h2>{study.name}</h2><p>{r.summary}</p><Link href="/research" className="cab-button">სრული კვლევის ნახვა →</Link></section>
    <div className="cab-grid fs-links">
      <Link href="/research#strategy"><span>სტრატეგია</span><strong>{priorities[r.plan.priority]} →</strong><p>{r.plan.objective}</p></Link>
      <Link href="/research#week"><span>პირველი კვირა · {shortDate(r.start)} – {shortDate(shift(r.start,6))}</span><strong>კვირის გეგმა →</strong><p>{r.week.focus}</p></Link>
    </div>
  </>
}

export function StudyView({study,paid=false,invite=false}:{study:FreeStudy;paid?:boolean;invite?:boolean}){
  const {result:r}=study
  if(study.status==="running")return <Waiting/>
  if(!r){
    const siteIssue=study.error==="unavailable"||study.error==="insufficient"
    return <section className="cab-panel" role="status"><h2>{study.name}</h2>
      <p>{siteIssue?"ვებსაიტის მთავარი გვერდიდან საკმარისი ინფორმაცია ვერ მივიღეთ.":"კვლევის დასრულება დროებით ვერ მოხერხდა."} მონაცემები შენახულია და უფასო კვლევა არ დაგიკარგავს.</p>
      {study.website&&<p>{study.website}</p>}
      {!paid&&<Retry supplement={siteIssue&&study.notes.length<12}/>}
    </section>
  }
  const {plan,week,evidence}=r
  return <article className="fs-report">
    <header className="fs-head">
      <span className="cab-tag">ბრენდის პირველადი დიაგნოსტიკა · {new Date(study.createdAt).toLocaleDateString("ka-GE",{timeZone:"Asia/Tbilisi"})}</span>
      <h2>{study.name}</h2>
      <p>{r.summary}</p>
      <div className="cab-actions fs-no-print"><a href="#strategy">სტრატეგია ↓</a><a href="#week">პირველი კვირის გეგმა ↓</a><PrintReport/></div>
    </header>
    <section className="fs-evidence">
      <div><h3>ძლიერი მხარეები</h3><ul>{r.strengths.map(s=><li key={s}>{s}</li>)}</ul></div>
      <div><h3>რა გვაქვს დასაზუსტებელი</h3><ul>{r.gaps.map(s=><li key={s}>{s}</li>)}</ul></div>
    </section>
    <details className="cab-panel fs-sources"><summary>რას ეყრდნობა შეფასება</summary>
      {evidence.site&&<p>ვებსაიტის მთავარი გვერდი · <a href={evidence.site.url} target="_blank" rel="noreferrer">{evidence.host} ↗</a> · {evidence.observed}</p>}
      {study.notes&&<p>შენი აღწერა · {study.notes}</p>}
      {r.findings.map(f=><div key={f.key}><h3>{f.name}</h3><p>{f.title}</p><p>{f.why}</p></div>)}
    </details>
    <section id="strategy" className="fs-block">
      <span className="cab-tag">სტრატეგია</span><h2>{priorities[plan.priority]}</h2>
      <p className="fs-lead">{plan.objective}</p><p>{plan.rationale}</p>
      <ol>{plan.path.map(s=><li key={s}>{s}</li>)}</ol>
      <p className="cab-help">პირველი მაჩვენებელი · {measures[plan.signal]}</p>
    </section>
    <section id="week" className="fs-block">
      <span className="cab-tag">{shortDate(r.start)} – {shortDate(shift(r.start,6))}</span>
      <h2>პირველი კვირის გეგმა</h2>
      <p className="fs-lead">{week.focus}</p><p>{week.basis}</p>
      <p className="cab-help">თარიღები და არხები ჩვენი რეკომენდაციაა. ავტომატური გამოქვეყნება გამორთულია.</p>
      {week.items.map((item,i)=><section key={i} className="fs-item">
        <div><time dateTime={item.date}>{day(item.date)}</time><span>{networks[item.channel]} · {formats[item.format]}</span></div>
        <div><h3>{item.title}</h3><p>{item.why}</p></div>
      </section>)}
      {week.preparation&&<p>{week.preparation}</p>}
      <h3>როგორ შევაფასებთ შედეგს</h3><p>{week.watch}</p>
    </section>
    {paid?<Link className="fs-no-print" href="/cabinet?tab=week">მიმდინარე კვირის ნახვა →</Link>:
      <section className="cab-panel fs-no-print"><h2>გავაგრძელოთ ამ გეგმით?</h2>
        <p>პოსტების მომზადება ფასიან ტარიფში შედის. ბრენდის მონაცემები, სტრატეგია და გეგმა შენარჩუნდება.</p>
        <Link className="cab-button" href={prefix+"#plans"}>პირველი კვირის პოსტების მომზადება →</Link>
      </section>}
    {invite&&!paid&&<Invite/>}
  </article>
}
