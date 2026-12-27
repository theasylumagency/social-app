import Link from "next/link"
import { ResearchResult } from "../measurement"
import { studyKey } from "../../lib/measurement-receipts"
import type { FreeStudy, StudyResult } from "../../lib/brand/free-study"
import type { ShortReport } from "../../blueprints/social/study/model"
import { networks } from "../../lib/brand/strategy"
import { formats } from "../../lib/brand/week"
import { Invite, PrintReport } from "./controls"
import { CopyPost } from "./copy-post"

type Props = { study: FreeStudy; result: StudyResult & { short: ShortReport }; section: "brand" | "strategy" | "week" | undefined; paid: boolean; invite: boolean; archived: boolean }
const plans = "/cabinet?tab=subscription#plans"
const date = (value: string) => new Date(value).toLocaleDateString("ka-GE", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Tbilisi" })
const channelName = (channel: string) => Object.hasOwn(networks, channel) ? networks[channel as keyof typeof networks] : channel
const money = (amount: string, currency: string) => Number(amount) === 0 ? "უფასოდ" : Number(amount).toLocaleString("fr-FR") + " " + (currency === "GEL" ? "₾" : currency)
function priceLabel(p: ShortReport["buyers"][number]["prices"][number]) {
  const amount = money(p.amount, p.currency)
  const term = { listed: "", from: "-დან", sale: " (აქცია)", regular: " (ჩვეულებრივი ფასი)", range_low: "-დან", range_high: "-მდე" }
  return p.name + " · " + amount + term[p.kind]
}
const host = (url: string) => new URL(url).hostname.replace(/^www\./, "")
const sentence = (text: string) => /[.!?…]$/u.test(text.trim()) ? text.trim() : text.trim() + "."
const use = { continue: "ვაგრძელებთ", activate: "ვიწყებთ", add: "ვამატებთ" } as Record<string, string>

export const isShort = (result: StudyResult | null | undefined): result is StudyResult & { short: ShortReport } => result?.engine === "short" && !!result.short

function Buyer({ buyer: b }: { buyer: ShortReport["buyers"][number] }) {
  return <section className="ss-buyer">
    <h3>{b.name}</h3>
    <p>{b.moment}</p>
    <blockquote>{b.question}</blockquote>
    <dl>
      <dt>რას ადარებს</dt><dd>{b.alternatives.join(" · ")}</dd>
      <dt>რა აჩერებს</dt><dd>{b.hesitation}</dd>
      <dt>რით პასუხობ</dt><dd>{b.answer}</dd>
      {b.prices.length > 0 && <><dt>ფასი</dt><dd>{b.prices.map(priceLabel).join(" / ")}</dd></>}
    </dl>
  </section>
}

function Post({ short }: { short: ShortReport }) {
  const { post, ideas } = short
  return <>
    <article className="ss-post">
      <header><span>{channelName(post.channel)} · {formats[post.format]}</span><CopyPost text={[post.caption, ...post.frames].join("\n\n")} /></header>
      <h3>{post.title}</h3>
      <div className="ss-caption">{post.caption}</div>
      {post.frames.length > 0 && <ol className="ss-frames">{post.frames.map((frame, i) => <li key={i}>{frame}</li>)}</ol>}
      <p className="ss-visual"><strong>ვიზუალის იდეა</strong> {post.visual}</p>
    </article>
    <p>{post.why}</p>
    {ideas.length > 0 && <><h3>კიდევ {ideas.length === 1 ? "ერთი" : "ორი"} იდეა</h3>
      <ul className="ss-ideas">{ideas.map(idea => <li key={idea.title}><strong>{idea.title}</strong><span>{idea.idea}</span></li>)}</ul></>}
  </>
}

/** One page, read top to bottom. There is no week here: planning starts with a subscription. */
export function ShortStudyView({ study, result: r, section, paid, invite, archived }: Props) {
  const { short, plan, evidence } = r
  const ownPrices = [...new Set(short.buyers.flatMap(b => b.prices.map(priceLabel)))]
  const active = short.channels.filter(c => use[c.action]), later = short.channels.filter(c => !use[c.action])
  return <article className="fs-report ss-report">
    {!section && !archived && study.brandId && <ResearchResult receipt={studyKey(study.brandId)} full />}
    {!section && <header className="fs-mast">
      <div><div className="fs-metadata">ბრენდის კვლევა <span>·</span> <time dateTime={study.createdAt}>{date(study.createdAt)}</time></div>
        <div className="fs-title"><h1>{study.name}</h1></div></div>
      <div className="fs-actions fs-no-print"><PrintReport compact /></div>
    </header>}
    {!section && <nav className="ss-jump fs-no-print" aria-label="კვლევის ნაწილები">
      <a href="#buyers">მყიდველი</a><a href="#market">{short.competitors.length ? "კონკურენტები" : "განსხვავება"}</a><a href="#strategy">სტრატეგია</a><a href="#post">პოსტის ნიმუში</a>
    </nav>}

    {(!section || section === "brand") && <>
      <section id="brand" className="fs-block">
        {section && <h2>ბრენდის შეფასება</h2>}
        <p className="fs-lead">{r.summary}</p>
        {!!short.conflicts?.length && <details className="fs-detail" open>
          <summary>რომელი მონაცემებია დასაზუსტებელი</summary>
          <p>ერთ გვერდზე სხვადასხვა ჩანაწერი ვნახეთ. გადაამოწმე, ერთსა და იმავე მოდელსა და პირობებს ეხება თუ არა ორივე.</p>
          <ul>{short.conflicts.map((c, i) => <li key={i}><a href={c.url} target="_blank" rel="noopener noreferrer nofollow">{c.title || "წყარო"} ↗</a> · {c.excerpts.join(" / ")}</li>)}</ul>
        </details>}
        {r.strengths.length > 0 && <details className="fs-detail"><summary>რით გამოირჩევა ბრენდი</summary><ul>{r.strengths.map(s => <li key={s}>{s}</li>)}</ul></details>}
      </section>
      <section id="buyers" className="fs-block">
        <h2>ვინ ყიდულობს და რა აჩერებს</h2>
        <div className="ss-buyers">{short.buyers.map(b => <Buyer key={b.name} buyer={b} />)}</div>
      </section>
      <section id="market" className="fs-block">
        <h2>{short.competitors.length ? "შენ და კონკურენტები" : "რით განსხვავდები"}</h2>
        <p>{short.difference}</p>
        {short.competitors.length > 0 && <>
          {ownPrices.length > 0 && <p><strong>{study.name}</strong> · {ownPrices.join(" / ")}</p>}
          <ul className="ss-rivals">{short.competitors.map(c => <li key={c.url}>
            <div><strong>{c.name}</strong><a href={c.url} target="_blank" rel="noreferrer nofollow">{host(c.url)} ↗</a><span>{c.price || "ფასი ვერ დადასტურდა"}</span></div>
            <div><p>{c.offer}</p><p>{c.contrast}</p></div>
          </li>)}</ul>
          <p className="cab-help">მონაცემები კონკურენტების საჯარო გვერდებიდანაა · {date(short.searchedAt)}</p>
        </>}
      </section>
    </>}

    {(!section || section === "strategy") && <section id="strategy" className="fs-block">
      <h2>{section ? "სტრატეგია" : "რით დავიწყოთ"}</h2>
      <p className="fs-lead">{plan.objective}</p>
      <p>{plan.rationale}</p>
      {plan.path.length > 0 && <ol>{plan.path.map(step => <li key={step}>{step}</li>)}</ol>}
      {active.length > 0 && <dl className="ss-channels">{active.map(c => <div key={c.channel}><dt>{channelName(c.channel)} · {use[c.action]}</dt><dd>{sentence(c.role)} {c.reason}</dd></div>)}</dl>}
      {later.length > 0 && <details className="fs-detail"><summary>რა გადავდეთ და რატომ</summary>{later.map(c => <p key={c.channel}><strong>{channelName(c.channel)}</strong> · {c.reason}</p>)}</details>}
    </section>}

    {(!section || section === "week") && <section id="post" className="fs-block">
      <h2>პოსტის ნიმუში შენი ბრენდისთვის</h2>
      <Post short={short} />
    </section>}

    {(!section || section === "brand") && r.gaps.length > 0 && <section className="fs-block">
      <h2>{r.gaps.length === 1 ? "ერთი კითხვა შენთან" : "ორი კითხვა შენთან"}</h2>
      <ul>{r.gaps.map(question => <li key={question}>{question}</li>)}</ul>
    </section>}

    {archived || section === "brand" || section === "strategy" ? null : paid ? <Link className="fs-no-print" href="/cabinet?tab=week">მიმდინარე კვირის ნახვა →</Link> :
      <section className="cab-panel fs-no-print fs-proposal"><h2>პირველი კვირა აქედან იწყება</h2>
        <p>გამოწერის შემდეგ ამ სტრატეგიით შევადგენთ კვირის გეგმას და პოსტებს მას მოვარგებთ. გამოქვეყნებამდე შენთან შევათანხმებთ.</p>
        <Link className="cab-button" href={plans}>ტარიფების ნახვა →</Link>
        <small>პირველ რეალურ გამოწერაზე მოქმედებს <Link href="/refunds">თანხის დაბრუნების 30-დღიანი გარანტია</Link>.</small>
      </section>}
    {(!section || section === "brand") && <details className="cab-panel fs-sources"><summary>რას ეყრდნობა კვლევა</summary>
      {evidence.site && <p>ვებსაიტი · <a href={evidence.site.url} target="_blank" rel="noreferrer">{evidence.host} ↗</a> · {evidence.observed}</p>}
      {short.pages.length > 0 && <p>შესწავლილი გვერდები · {short.pages.join(" · ")}</p>}
      {study.notes && <p>შენი აღწერა · {study.notes}</p>}
    </details>}
    {section && <PrintReport />}
    {!section && invite && !paid && !archived && <Invite />}
  </article>
}
