import Link from "next/link"
import { Icon as ChannelIcon } from "../workspace/icons"
import type { FreeStudy, StudyResult } from "../../lib/brand/free-study"
import { networks, shortDate } from "../../lib/brand/strategy"
import { formatLabel } from "../../lib/brand/week"
import { shift } from "../../application/analytics/brand-overview"
import { PrintReport } from "./controls"

export function hasReportLayout(study: FreeStudy | null, paid: boolean, archived: boolean) {
  return !paid && !archived && study?.status === "ready" &&
    (study.result?.engine === "short" || study.result?.engine === "f1" && !!study.result.research)
}

const symbols = {
  forward: <path d="M4 12h16m-7-7 7 7-7 7"/>,
  back: <path d="M20 12H4m7-7-7 7 7 7"/>,
  next: <path d="m9 6 6 6-6 6"/>,
  saved: <><circle cx="12" cy="12" r="9"/><path d="m8 12 2.6 2.6 5.5-5.7"/></>,
  history: <path d="M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v5l3.5 2"/>,
  brand: <path d="m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5"/>,
  buyers: <><circle cx="9" cy="8" r="3.5"/><path d="M2 20v-1.5a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5V20m0-15.5a3.5 3.5 0 0 1 0 7M18 14a5 5 0 0 1 4 5v1"/></>,
  strategy: <><circle cx="12" cy="12" r="9.5"/><path d="m16.5 7.5-2.7 6.3-6.3 2.7 2.7-6.3z"/></>,
  target: <><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="8.5"/><path d="M12 1v4m0 14v4M1 12h4m14 0h4"/></>,
}
function Icon({ name }: { name: keyof typeof symbols }) {
  return <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none"
    stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{symbols[name]}</svg>
}

function Wave() {
  return <svg className="fs-wave" viewBox="0 0 520 140" preserveAspectRatio="none" fill="none" aria-hidden="true">
    {Array.from({length: 26}, (_, i) => <path key={i} stroke="currentColor" strokeWidth=".9"
      d={`M-10 ${137+i*2} C160 ${175-i*2} 214 ${24+i*6} 345 ${92+i*2} S470 ${6+i*3} 540 ${6+i*3}`}/>)}
  </svg>
}

const chapters = [
  ["brand", "ბრენდის შეფასება", "როგორ ჩანს შენი ბრენდი"],
  ["buyers", "მყიდველის თვალით", "რა გავლენას ახდენს არჩევანზე"],
  ["strategy", "სტრატეგია", "მიზანი და მოქმედების გეგმა"],
] as const

export function ReportBrief({ study, result }: {study: FreeStudy; result: StudyResult}) {
  const { research, week, start, plan } = result
  const audience = research?.audience?.trim()
  const end = shift(start, 6)
  const date = new Date(study.createdAt).toLocaleDateString("ka-GE", {day:"numeric",month:"long",year:"numeric",timeZone:"Asia/Tbilisi"})
  const entries = chapters.filter(([key]) => key !== "buyers" || research?.buyers.length)
  const firstItems = week.items.slice(0, 4)
  const more = week.items.length - firstItems.length
  return <>
    <header className="fs-mast">
      <div>
        <div className="fs-metadata">ბრენდის კვლევა <span>·</span> <time dateTime={study.createdAt}>{date}</time></div>
        <div className="fs-title"><h1>{study.name}</h1>
          <span className="fs-no-print"><Icon name="saved"/>შენახულია</span>
        </div>
      </div>
      <div className="fs-actions fs-no-print">
        {study.previous && <Link href="/research?view=previous" prefetch={false} title="წინა შეფასების ნახვა" aria-label="წინა შეფასება"><Icon name="history"/><span>წინა შეფასება</span></Link>}
        <PrintReport compact/>
      </div>
    </header>
    <div className="fs-brief fs-no-print">
      <div className="fs-spread">
        <section className="fs-direction">
          <Wave/>
          <span><Icon name={audience ? "buyers" : "target"}/>{audience ? "მთავარი აუდიტორია" : "ჩვენი მიზანი"}</span>
          <h2>{audience || plan.objective}</h2>
          {week.focus && week.focus !== (audience || plan.objective) && <div>
            <h3>პირველი კვირის მიზანი</h3>
            <p>{week.focus}</p>
          </div>}
          <a className="cab-button" href="#week">კვირის გეგმის ნახვა <Icon name="forward"/></a>
        </section>
        <section className="fs-agenda">
          <div className="fs-agenda-head">
            <h2>პირველი კვირა</h2>
            <span>{start.slice(0,7)===end.slice(0,7) ? Number(start.slice(-2)) : shortDate(start)}–{shortDate(end)}</span>
          </div>
          {firstItems.length ? <ol>{firstItems.map((item, i) =>
            <li key={i}><a href={"#topic-"+(i+1)}>
              <time dateTime={item.date}><b>{Number(item.date.slice(-2))}</b>{shortDate(item.date).split(" ")[1]}</time>
              <span>
                <small><ChannelIcon name={item.channel} className={"fs-"+item.channel}/>{(item.channels?.length ? item.channels : [item.channel]).map(c => networks[c]).join(" · ")} · {formatLabel(item.format,item.channels?.length ? item.channels : [item.channel])}</small>
                <strong>{item.title}</strong>
              </span>
              <Icon name="next"/>
            </a></li>)}</ol> : <p>{research?.schedule || week.basis}</p>}
          {more>0 && <a className="fs-more" href="#week">კიდევ {more} თემა <Icon name="forward"/></a>}
        </section>
      </div>
      <nav className="fs-index" aria-label="კვლევის დეტალები">
        {entries.map(([key, title, hint]) => <a key={key} href={"#"+key}>
          <Icon name={key}/><span><strong>{title}</strong><small>{hint}</small></span><Icon name="next"/>
        </a>)}
      </nav>
    </div>
    <nav className="fs-chapter-nav fs-no-print" aria-label="კვლევის თავები">
      <a href="#brief"><Icon name="back"/>შეჯამება</a>
      {entries.map(([key, title]) => <a key={key} href={"#"+key}>{title}</a>)}
      <a href="#week">კვირის გეგმა</a>
    </nav>
  </>
}
