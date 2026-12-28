import { Presentation } from "../cabinet/presentation"
import {hasBusinessDescription} from "../../application/brand-discovery/source-notes"
import Link from "next/link"
import type { ReactNode } from "react"
import { ReportBrief, hasReportLayout } from "./report-brief"
import { ShortStudyView, isShort } from "./short-study"
import { StudyBriefing } from "../cabinet/briefing"
import { ResearchResult } from "../measurement"
import { studyKey } from "../../lib/measurement-receipts"
import type { StudyBuyer,StudyPlacement } from "../../lib/brand/initial-study"
import type { FreeStudy } from "../../lib/brand/free-study"
import { shift } from "../../application/analytics/brand-overview"
import { priorities, networks, measures, shortDate } from "../../lib/brand/strategy"
import { formats } from "../../lib/brand/week"
import { Invite, PrintReport, Retry, Waiting } from "./controls"

const prefix="/cabinet?tab=subscription"
const day=(d:string)=>new Intl.DateTimeFormat("ka-GE",{weekday:"long",day:"numeric",month:"long",timeZone:"Asia/Tbilisi"}).format(new Date(d+"T00:00:00Z"))

export function FreeOverview({study,eligible}:{study:FreeStudy|null;eligible:boolean}){
  if(!study)return eligible?null:<section className="cab-panel">
    <h2>შენი სამუშაო სივრცე</h2>
    <p>შენახული შედეგები შეგიძლია ნებისმიერ დროს ნახო. ბრენდზე მუშაობის გასაგრძელებლად განაახლე გამოწერა.</p>
    <div className="cab-actions"><Link href="/research">კვლევების არქივი →</Link><Link href={prefix}>გამოწერის მართვა →</Link></div>
  </section>
  if(study.status==="running"&&!study.previous)return <Waiting stage={study.stage}/>
  if(!study.result)return <>
    <StudyView study={study}/>
    {study.previous&&<Link href="/research?view=previous">წინა შეფასების ნახვა →</Link>}
  </>
  return <>
    {study.status==="ready"&&study.brandId&&<ResearchResult receipt={studyKey(study.brandId)}/>}
    <StudyBriefing study={study}/>
  </>
}

const priceLabels={listed:"მითითებული ფასი",regular:"სტანდარტული ფასი",sale:"ფასდაკლებით",from:"საწყისი ფასი",range_low:"დიაპაზონის ქვედა ზღვარი",range_high:"დიაპაზონის ზედა ზღვარი"}
const actionLabels={continue:"გაგრძელება",activate:"გააქტიურება",add:"დამატება",deprioritize:"დაბალი პრიორიტეტი",doNotUse:"არ გამოვიყენოთ"}
const levelLabels={public:"საჯარო გამოხმაურება",connected:"ანგარიშის სტატისტიკა",downstream:"შემდგომი მოქმედება"}
const boostLabels={test:"რეკლამის მცირე ცდა",observe:"ჯერ დავაკვირდეთ",skip:"რეკლამას არ გირჩევთ"}

function Fold({reader,title,children}:{reader:boolean;title:string;children:ReactNode}){
  if(!reader)return <>{children}</>
  return <details className="fs-fold"><summary>{title}</summary><div>{children}</div></details>
}

function BuyerCard({buyer:b,reader}:{buyer:StudyBuyer;reader:boolean}){
  const title=<>
    {b.offers.length>0&&<span className="cab-tag">{b.offers.join(" · ")}</span>}
    <h3>{b.question}</h3>
  </>
  const analysis=<>
    <p>{b.buyer}</p>
    <p>{b.value}</p>
    {b.prices.length>0&&<ul>{b.prices.map((p,i)=><li key={i}>
      {p.name}{p.sku?" · "+p.sku:""} · {priceLabels[p.kind]} · <strong>{p.amount} {p.currency}</strong>
      {p.capturedAt&&<> · <time dateTime={p.capturedAt}>{new Date(p.capturedAt).toLocaleDateString("ka-GE",{timeZone:"Asia/Tbilisi"})}</time></>}
    </li>)}</ul>}
    <p>{b.priceReasoning}</p>
    <details className="fs-detail">
      <summary>რას ადარებს მყიდველი და როგორ შევამოწმოთ ეს ვარაუდი</summary>
      {b.alternatives.length>0&&<ul>{b.alternatives.map((a,i)=><li key={i}>{a}</li>)}</ul>}
      <h4>რამ შეიძლება გადააფიქრებინოს</h4><p>{b.noPurchase}</p>
      <h4>როდის და რატომ გენდობა</h4><p>{b.timing}</p><p>{b.trust}</p>
      <h4>სად ვეძებოთ მყიდველი</h4><p>{b.marketComparison}</p>
      <h4>პირველი შემოწმება</h4><p>{b.firstTest}</p><p>{b.disconfirm}</p>
    </details>
  </>
  if(reader)return <details className="fs-fold fs-decision"><summary>{title}</summary><div>{analysis}</div></details>
  return <section className="fs-buyer">{title}{analysis}</section>
}

function Guidance({item}:{item:StudyPlacement}){
  const c=item.consideration
  return <>
    {!!item.checks?.length&&<details className="fs-detail">
      <summary>რა მოვამზადოთ · {shortDate(item.checks.map(t=>t.deadline).sort()[0]!)}{item.checks.some(c=>c.deadline===item.date)?" · გამოქვეყნებამდე":""}</summary><ul>{item.checks.map((t,i)=><li key={i}>{shortDate(t.deadline)} · {t.action}</li>)}</ul>
      {item.fallback&&<p><strong>თუ ვერ მოვასწრებთ</strong> · {item.fallback}</p>}
    </details>}
    {!item.checks?.length&&item.fallback&&<p><strong>თუ ვერ მოვასწრებთ</strong> · {item.fallback}</p>}
    {c&&<>
      {c.purchaseStep&&<p><strong>ნაბიჯი შეძენისკენ</strong> · {c.purchaseStep}</p>}
      <details className="fs-detail">
        <summary>{boostLabels[c.boost.decision]} · როგორ შევაფასოთ გამოხმაურება</summary>
        <p>{c.readerInterest}</p><p>{c.boost.reason}</p><p>{c.boost.signal}</p>
        {c.boost.study&&<><p>{c.boost.study.audience}</p><p>{c.boost.study.question}</p>
          <h4>როდის შევაჩეროთ ცდა</h4><p>{c.boost.study.stopRule}</p></>}
        {c.series&&<><h4>სერიის გაგრძელება</h4><p>{c.series.next}</p><p>{c.series.continueWhen}</p><p>{c.series.closeWhen}</p></>}
      </details>
    </>}
  </>
}

export function StudyView({study,paid=false,invite=false,archived=false,section}:{study:FreeStudy;section?:"brand"|"strategy"|"week";paid?:boolean;invite?:boolean;archived?:boolean}){
  const {result:r}=study
  if(study.status==="running")return <Waiting stage={study.stage}/>
  if(!r){
    const siteIssue=study.error==="unavailable"||study.error==="insufficient"
    return <section className="cab-panel" role="status"><h2>{study.name}</h2>
      <p>{siteIssue?"ვებსაიტის მთავარი გვერდიდან საკმარისი ინფორმაცია ვერ მივიღეთ.":"კვლევის დასრულება დროებით ვერ მოხერხდა."} მონაცემები შენახულია და უფასო კვლევა არ დაგიკარგავს.</p>
      {study.website&&<p>{study.website}</p>}
      {!paid&&<Retry supplement={siteIssue&&!hasBusinessDescription(study.notes)} remaining={1400-study.notes.length-(study.notes?1:0)}/>}
    </section>
  }
  if(r.engine==="diagnosis")return <section className="cab-panel fs-diagnosis">
    {!paid&&!archived&&study.brandId&&<ResearchResult receipt={studyKey(study.brandId)}/>}
    <Presentation document={r.presentation}/>
    {!!r.presentation.questions.length&&<section>
      <h3>რა დარჩა გასარკვევი</h3>
      {r.presentation.questions.map(({question,whyItMatters},index)=><div key={index}>
        <h4>{question}</h4><p>{whyItMatters}</p>
      </div>)}
    </section>}
    <div className="cab-actions fs-no-print"><PrintReport/></div>
    {paid?<Link className="cab-button fs-no-print" href="/cabinet?tab=brand#research">სრული კვლევის გაგრძელება →</Link>:
      <section className="fs-no-print">
        <h3>როგორ გავაგრძელებთ</h3>
        <p>გამოწერის შემდეგ გუნდი ამ კვლევას გააღრმავებს. შეძლებ დააზუსტო ფაქტები და დაუკავშირო ბრენდს სოციალური გვერდები. სტრატეგიას მხოლოდ დაკავშირებული არხებისთვის შევადგენთ.</p>
        <Link className="cab-button" href={prefix+"#plans"}>ტარიფების ნახვა →</Link>
      </section>}
  </section>
  if(isShort(r))return <ShortStudyView study={study} result={r} section={section} paid={paid} invite={invite} archived={archived}/>
  const {plan,week,evidence,research}=r
  const reader=!section&&hasReportLayout(study,paid,archived)
  const brand=<>
    {research?.positioning&&research.positioning!==r.summary&&
      <Fold title="როგორ არის წარმოდგენილი ბრენდი" reader={reader}><p>{research.positioning}</p></Fold>}
    {(r.strengths.length>0||r.gaps.length>0)&&<section className="fs-evidence">
      {r.strengths.length>0&&<div><h3>{research?"რით გამოირჩევა ბრენდი":"ძლიერი მხარეები"}</h3><ul>{r.strengths.map(s=><li key={s}>{s}</li>)}</ul></div>}
      {r.gaps.length>0&&<div><h3>რა გვაქვს დასაზუსტებელი</h3><ul>{r.gaps.map(s=><li key={s}>{s}</li>)}</ul></div>}
    </section>}
    {(evidence.site||study.notes||research?.pages.length||r.findings.length>0)&&<details className="cab-panel fs-sources"><summary>რას ეყრდნობა შეფასება</summary>
      {evidence.site&&<p>ვებსაიტის მთავარი გვერდი · <a href={evidence.site.url} target="_blank" rel="noreferrer">{evidence.host} ↗</a> · {evidence.observed}</p>}
      {!!research?.pages.length&&<p>შესწავლილი გვერდები · {research.pages.join(" · ")}</p>}
      {study.notes&&<p>შენი აღწერა · {study.notes}</p>}
      {r.findings.map(f=><div key={f.key}><h3>{f.name}</h3><p>{f.title}</p><p>{f.why}</p></div>)}
    </details>}
  </>
  return <article className={reader?"fs-report fs-reader":"fs-report"} id={reader?"brief":undefined} tabIndex={reader?-1:undefined}>
    {!section&&!archived&&study.status==="ready"&&study.brandId&&<ResearchResult receipt={studyKey(study.brandId)} full/>}
    {section?null:reader?<ReportBrief study={study} result={r}/>:<header className="fs-head">
      <span className="cab-tag">{r.research?"ბრენდის კვლევა":"ბრენდის პირველადი დიაგნოსტიკა"} · {new Date(study.createdAt).toLocaleDateString("ka-GE",{timeZone:"Asia/Tbilisi"})}</span>
      <h2>{study.name}</h2>
      <p>{r.summary}</p>
      <div className="cab-actions fs-no-print">{!!research?.buyers.length&&<a href="#buyers">მყიდველი ↓</a>}<a href="#strategy">სტრატეგია ↓</a><a href="#week">პირველი კვირის გეგმა ↓</a><PrintReport/></div>
    </header>}
    {(!section||section==="brand")&&<>
    {reader||section?<section id="brand" className="fs-block" tabIndex={-1}>
      <h2>ბრენდის შეფასება</h2><p className="fs-lead">{r.summary}</p>{brand}
    </section>:brand}
    {!!research?.buyers.length&&<section id="buyers" className="fs-block" tabIndex={reader?-1:undefined}>
      <span className="cab-tag">მყიდველის თვალით</span><h2>როგორ მიიღებს გადაწყვეტილებას?</h2>
      <p className="cab-help">ეს კითხვები მყიდველის შესაძლო მოტივებს ასახავს.{research.buyers.some(b=>b.prices.length>0)?" ფასები კვლევის დროს საიტზე იყო მითითებული.":""}</p>
      {research.priceReview&&<details className="fs-detail">
        <summary>გადამოწმებული ტარიფები · {new Date(research.priceReview.capturedAt).toLocaleDateString("ka-GE",{timeZone:"Asia/Tbilisi"})}</summary>
        <p>მყიდველის შეფასება განახლდა ტარიფების ცალკე გადამოწმების შემდეგ. სტრატეგია და კვირის თემები უცვლელია.</p>
        <ul>{research.priceReview.prices.map(p=><li key={p.name}>{p.name} · {p.amount} {p.currency}</li>)}</ul>
        <a href={research.priceReview.source} target="_blank" rel="noreferrer">ტარიფების წყარო ↗</a>
      </details>}
      {research.buyers.map((buyer,i)=><BuyerCard key={i} buyer={buyer} reader={reader}/>)}
    </section>}
    {section&&<div className="cab-actions fs-no-print">
      <Link href="/research" prefetch={false}>სრული კვლევა და არქივი →</Link>
      <Link href="/cabinet?tab=strategy">სტრატეგია →</Link>
    </div>}
    </>}
    {(!section||section==="strategy")&&<section id="strategy" className="fs-block" tabIndex={reader?-1:undefined}>
      <span className="cab-tag">სტრატეგია</span><h2>{research?"რის მიღწევას ვგეგმავთ":priorities[plan.priority]}</h2>
      <p className="fs-lead">{plan.objective}</p>
      <Fold reader={reader} title="რატომ შევარჩიეთ ეს მიმართულება">
        <p>{plan.rationale}</p>
        {research?.horizon&&<p>{research.horizon}</p>}
      </Fold>
      {plan.path.length>0&&<Fold reader={reader} title="როგორ მივაღწევთ მიზანს">
        <ol>{plan.path.map(s=><li key={s}>{s}</li>)}</ol>
      </Fold>}
      {!!research?.channels.length&&<details className="fs-detail"><summary>რომელი არხი გამოვიყენოთ და რატომ</summary>
        {research.channels.map((c,i)=><div key={i}><h4>{c.channel==="instagram"||c.channel==="facebook"||c.channel==="linkedin"?networks[c.channel]:c.channel} · {actionLabels[c.action]}</h4>
          <p>{c.role}</p><p>{c.reason}</p></div>)}
      </details>}
      {!!research?.measurement.length&&<Fold reader={reader} title="როგორ შევაფასებთ წინსვლას">
        {!reader&&<h3>როგორ შევაფასებთ წინსვლას</h3>}
        {research.measurement.map((m,i)=><div key={i}><span className="cab-tag">{levelLabels[m.level]}</span>
          <p><strong>{m.signal}</strong></p><p>{m.interpretation}</p></div>)}</Fold>}
      {!research&&<p className="cab-help">პირველი მაჩვენებელი · {measures[plan.signal]}</p>}
      {section&&<Link href="/cabinet?tab=week" className="fs-no-print">პირველი კვირის გეგმა →</Link>}
    </section>}
    {(!section||section==="week")&&<section id="week" className="fs-block" tabIndex={reader?-1:undefined}>
      <span className="cab-tag">{shortDate(r.start)} – {shortDate(shift(r.start,6))}</span>
      <h2>პირველი კვირის გეგმა</h2>
      <p className="fs-lead">{week.focus}</p>
      <Fold reader={reader&&week.items.length>0} title="ვის მივმართავთ და რატომ">
        <p>{week.basis}</p>
        {research?.audience&&<p><strong>ვის მივმართავთ</strong> · {research.audience}</p>}
        {research?.schedule&&research.schedule!==week.focus&&<p>{research.schedule}</p>}
      </Fold>
      {week.items.length>0&&<p className="cab-help">თარიღები და არხები ჩვენი რეკომენდაციაა. კვლევა პოსტებს არ აქვეყნებს და რეკლამას არ უშვებს.</p>}
      {week.items.map((item,i)=><section key={i} className="fs-item" id={reader?"topic-"+(i+1):undefined} tabIndex={reader?-1:undefined}>
        <div><time dateTime={item.date}>{day(item.date)}</time><span>{(item.channels??[item.channel]).map(c=>networks[c]).join(" · ")} · {formats[item.format]}</span></div>
        <div><h3>{item.title}</h3><p>{item.why}</p><Guidance item={item}/></div>
      </section>)}
      {week.preparation&&<p>{week.preparation}</p>}
      {research?.progress.length?<Fold reader={reader} title="რას დავაკვირდებით პირველ კვირაში">
        {!reader&&<h3>რას დავაკვირდებით პირველ კვირაში</h3>}
        <ul>{research.progress.map(s=><li key={s}>{s}</li>)}</ul></Fold>:!research&&week.watch&&<><h3>როგორ შევაფასებთ შედეგს</h3><p>{week.watch}</p></>}
    </section>}
    {section&&<PrintReport/>}
    {archived||(section&&section!=="week")?null:paid?<Link className="fs-no-print" href="/cabinet?tab=week">მიმდინარე კვირის ნახვა →</Link>:
      <section className="cab-panel fs-no-print fs-proposal"><h2>{reader?"გინდა, პოსტებიც მოვამზადოთ?":"გავაგრძელოთ ამ გეგმით?"}</h2>
        <p>პოსტების მომზადება ფასიან ტარიფში შედის. ბრენდის მონაცემები, სტრატეგია და გეგმა შენარჩუნდება.</p>
        <Link className="cab-button" href={prefix+"#plans"}>{reader||section?"ტარიფების ნახვა →":"პირველი კვირის პოსტების მომზადება →"}</Link>
      </section>}
    {!section&&invite&&!paid&&!archived&&<Invite/>}
  </article>
}
