import type { PresentationBlock, PresentationDocument, PresentationSource } from "../../blueprints/social/brand-discovery/presentation"
import { publicSourceUrl } from "../../blueprints/social/brand-discovery/public-source-url"

const statusText = { observation: "დაკვირვება", interpretation: "შეფასება", hypothesis: "ვარაუდი", recommendation: "რეკომენდაცია" }
const sourceText = { trend: "ბაზრის ტენდენცია", company: "კომპანიის როლი", page: "ვებსაიტი", owner: "დამკვეთი", local: "ადგილობრივი ბაზარი", international: "საერთაშორისო ბაზარი", price: "ფასი კვლევის დღეს" }
type SourceIndex = ReadonlyMap<string, PresentationSource>

function DateStamp({ value }: { value: string }) {
  const d = new Date(value)
  if (!Number.isFinite(d.valueOf())) return null
  return <time dateTime={value}>{d.toLocaleDateString("ka-GE", { timeZone: "Asia/Tbilisi", year: "numeric", month: "short", day: "numeric" })}</time>
}

function Basis({ value }: { value: PresentationBlock["basis"] }) {
  return <span className={"ps-basis ps-" + value}>{statusText[value]}</span>
}

function Evidence({ refs, index }: { refs: string[]; index: SourceIndex }) {
  const items = refs.flatMap(key => index.get(key) ?? [])
  if (!items.length) return null
  return <details className="ps-evidence">
    <summary>
      <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <path d="M7 12.8 13 7m-5 0 2-2a3.6 3.6 0 0 1 5 5l-2 2m-1 1-2 2a3.6 3.6 0 0 1-5-5l2-2" strokeLinecap="round"/>
      </svg>
      {items.length === 1 ? "წყაროს ნახვა" : "საფუძვლის ნახვა"}
      {items.length > 1 && <span className="ps-count">{items.length}</span>}
    </summary>
    <ul>{items.map(s => {
      const href = publicSourceUrl(s.url)
      return <li key={s.key}>
        <div className="ps-caption">{sourceText[s.kind]} <DateStamp value={s.capturedAt}/></div>
        <strong>{s.title}</strong>
        {s.kind !== "owner" && <p>{s.excerpt ? "„" + s.excerpt + "“" : s.statement}</p>}
        {href && <a href={href} target="_blank" rel="noopener noreferrer">{new URL(href).hostname} <span aria-hidden="true">↗</span></a>}
      </li>
    })}</ul>
  </details>
}

function Rows({ block, index }: { block: PresentationBlock; index: SourceIndex }) {
  if (!block.rows.length) return null
  const description = (r: PresentationBlock["rows"][number]) => <><p>{r.text}</p><Evidence index={index} refs={r.refs}/></>
  if (block.kind === "comparison") {
    return <table className="ps-table" aria-label={block.title}><tbody>
      {block.rows.map((r, i) => <tr key={i}><th scope="row">{r.label}</th><td>{description(r)}</td></tr>)}
    </tbody></table>
  }
  if (block.kind === "sequence") {
    return <ol className="ps-sequence">{block.rows.map((r, i) => <li key={i}>
      <span aria-hidden="true">{String(i + 1).padStart(2, "0")}</span><strong>{r.label}</strong>{description(r)}
    </li>)}</ol>
  }
  return <dl className="ps-rows">{block.rows.map((r, i) => <div key={i}><dt>{r.label}</dt><dd>{description(r)}</dd></div>)}</dl>
}

function Block({ block, index, order }: { block: PresentationBlock; index: SourceIndex; order: number }) {
  const quote = block.kind === "quote" && block.refs[0] && index.get(block.refs[0])
  const title = <h4>{block.title}</h4>
  const content = <>
    {quote && quote.excerpt && <figure>
      <blockquote>„{quote.excerpt}“</blockquote>
      <figcaption>{quote.title}</figcaption>
    </figure>}
    <p className="ps-prose">{block.text}</p>
    <Evidence index={index} refs={block.refs} />
    <Rows block={block} index={index}/>
  </>
  return <section className={"ps-block ps-" + block.kind}>
    <div className="ps-rail"><span aria-hidden="true">{String(order).padStart(2, "0")}</span><Basis value={block.basis}/></div>
    <div className="ps-main">
      {block.kind === "detail" ? <details className="ps-more"><summary>{title}</summary>{content}</details> : <>{title}{content}</>}
    </div>
  </section>
}

export function PresentationCover({byline, children}: {byline: string; children: React.ReactNode}) {
  return (
    <div className="ps-cover">
      <svg className="ps-waves" aria-hidden="true" viewBox="0 0 350 200" fill="none" preserveAspectRatio="xMaxYMin meet">
        {Array.from({ length: 18 }, (_, i) => <path key={i} d={`M-4 ${30 + i * 6} C110 ${-32 + i * 7},135 ${216 - i * 5},221 ${99 - i * 4} S341 ${9 + i * 6},399 ${20 + i * 8}`} stroke="currentColor" strokeWidth="1.1"/>)}
      </svg>
      <div className="ps-byline"><span>UNDA</span>{byline}</div>
      {children}
    </div>
  )
}

/** Pure rendering. Viewing the study, opening evidence and printing never start a model or a publication job. */
export function Presentation({ document: doc }: { document: PresentationDocument }) {
  const index = new Map(doc.sources.map(s => [s.key, s]))
  return <div className="ps-studio" lang="ka">
    <PresentationCover byline={doc.origin === "director" ? "სტრატეგიული დირექტორი" : "კვლევის გუნდი"}>
      <div className="ps-meta">
        <span>{doc.brand}</span><DateStamp value={doc.createdAt}/><span>ვერსია {doc.revision}</span>
      </div>
      <h3>{doc.title}</h3>
      <Basis value={doc.basis}/>
      <p className="ps-lead">{doc.lead}</p>
      <Evidence index={index} refs={doc.refs} />
    </PresentationCover>
    {doc.origin === "research" && <p className="ps-notice">დირექტორის პრეზენტაციის მომზადება ვერ მოხერხდა. აქ შეგიძლიათ გაეცნოთ გუნდის კვლევის შედეგებს.</p>}
    {doc.blocks.map((b, i) => <Block block={b} index={index} order={i + 1} key={i}/>)}
  </div>
}
