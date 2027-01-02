import type { FeedPage, FeedReport, FeedSlate, FeedStory } from "../blueprints/social/weekly-planning/feed-trial"
import { SOCIAL_CHANNEL_NAMES } from "../core/domain/operating-policy"

const formats = { text: "ტექსტი", image: "სურათი", carousel: "კარუსელი", reel: "რილსი", video: "ვიდეო" }
const shortDay = new Intl.DateTimeFormat("ka-GE", { weekday: "short", timeZone: "UTC" })
const longDay = new Intl.DateTimeFormat("ka-GE", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" })
const dates = new Intl.DateTimeFormat("ka-GE", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })

function escapeHtml(value: string | number) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;")
}

function notes(lines: [string, string | null][]) {
  return `<dl>${lines.map(([label, value]) => value
    ? `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd>` : "").join("")}</dl>`
}

function story(post: FeedStory, date: Date, reference: string) {
  const frames = post.format === "carousel" ? "სლაიდები" : post.format === "image" ? "სურათის ჩანაფიქრი" : "კადრები"
  return `<article>
    <div class="row"><h3>${reference}<time datetime="${date.toISOString().slice(0, 10)}">${escapeHtml(longDay.format(date))}</time></h3>
      <span class="format">${escapeHtml(formats[post.format])}</span></div>
    ${post.caption ? `<p class="caption" dir="auto">${escapeHtml(post.caption)}</p>` : ""}
    ${post.frames.length ? `<div class="scenes"><h4>${frames}</h4>
      <ol>${post.frames.map(frame => `<li>${escapeHtml(frame)}</li>`).join("")}</ol>
      ${post.sound ? `<h4>ხმა</h4><p>${escapeHtml(post.sound)}</p>` : ""}</div>` : ""}
    <details><summary>მომზადების დეტალები</summary>${notes([
      ["სამუშაო სათაური", post.title], ["რა უნდა შევინარჩუნოთ", post.keep], ["რა დაგვჭირდება", post.needs],
    ])}</details>
  </article>`
}

// Day one is the brand's calendar Monday. Keep date-only arithmetic independent of the viewer's timezone.
function slate(slate: FeedSlate, monday: number, id: string, variant: "A" | "B" | "" = "") {
  const dateOf = (day: number) => new Date(monday + (day - 1) * 86_400_000)
  // Preserve the director's A1, B1, ... references even across the week boundary.
  const reference = (post: FeedStory) => variant ? `${variant}${slate.posts.indexOf(post) + 1} · ` : ""
  function week(first: number) {
    const days = Array.from({ length: 7 }, (_, offset) => {
      const day = first + offset
      return { date: dateOf(day), anchor: `${id}-day-${day}`, posts: slate.posts.filter(post => post.day === day) }
    })
    const active = days.filter(day => day.posts.length)
    if (first === 8 && !active.length) return ""
    const range = dates.formatRange(dateOf(first), dateOf(first + 6))
    return `<section class="week">
      <div class="row"><h2>${first === 1 ? "პირველი კვირა" : "მეორე კვირა · წინასწარი მონახაზი"}</h2>
        <span>${escapeHtml(range)}</span></div>
      <div class="calendar">${days.map(({ date, anchor, posts }) => {
        const label = `${escapeHtml(shortDay.format(date))}<b>${date.getUTCDate()}</b>`
        return posts.length ? `<a href="#${anchor}" aria-label="${escapeHtml(longDay.format(date))} · ${posts.length} პოსტი">${label}</a>`
          : `<span>${label}</span>`
      }).join("")}</div>
      ${active.map(({ date, anchor, posts }) =>
        `<div id="${anchor}" class="day">${posts.map(post => story(post, date, reference(post))).join("")}</div>`
      ).join("") || "<p>ამ კვირისთვის პოსტი არ არის შემოთავაზებული.</p>"}
    </section>`
  }
  return week(1) + week(8) + (slate.whyReturn ? `<div class="return"><h3>${slate.posts.length ? "რატომ დაბრუნდება მკითხველი?" : "რატომ ვიღებთ პაუზას?"}</h3>
    <p>${escapeHtml(slate.whyReturn)}</p></div>` : "")
}

function recommended(page: FeedPage, monday: number, id: string) {
  const { strategy, intent, director } = page
  return `<div class="recommended">
    <aside>
      <details><summary>არხის სტრატეგია</summary>${notes([
        ["ვის ვესაუბრებით", strategy.audience], ["ვისთან ვიყოფთ მკითხველის ყურადღებას", strategy.attention],
        ["რას ვპირდებით მკითხველს", strategy.promise], ["სხვა არხების როლი", strategy.otherChannels],
        ["რას დავაკვირდებით", strategy.signal], ["რა რჩება გასარკვევი", strategy.uncertainty],
      ])}</details>
      <details><summary>კვირის ჩანაფიქრი</summary>${notes([
        ["პირველი კვირა", intent.first], ["შემდეგი კვირა · წინასწარი ჩანაფიქრი", intent.next],
      ])}</details>
      <details><summary>დირექტორის კომენტარი</summary><p>${escapeHtml(director)}</p></details>
    </aside>
    <div>${slate(page.selection, monday, id)}</div>
  </div>`
}

function comparison(page: FeedPage, monday: number, id: string) {
  const a = page.a
  const b = a === "open" ? "briefed" : "open"
  const method = {
    open: "კვირის მიზანი ავტორმა თავად შეარჩია.",
    briefed: "ავტორმა კვირის მიზანი სტრატეგისგან მიიღო.",
  }
  return `<div class="guide">
    <p>რომელ გვერდზე დაბრუნდებოდი? ჯერ ორივე ვარიანტი წაიკითხე, შემდეგ ნახე, როგორ შეიქმნა თითოეული.</p>
    <nav aria-label="ვარიანტები"><a href="#${id}-a">ვარიანტი A ↓</a><a href="#${id}-b">ვარიანტი B ↓</a></nav>
  </div>
  <div class="pair">
    <div id="${id}-a"><h2>ვარიანტი A</h2>${slate(page[a], monday, id + "-a", "A")}</div>
    <div id="${id}-b"><h2>ვარიანტი B</h2>${slate(page[b], monday, id + "-b", "B")}</div>
  </div>
  <details class="key"><summary>როგორ შეიქმნა A და B?</summary>
    <p>ორივე ვარიანტი არხის ერთსა და იმავე სტრატეგიას ეყრდნობა.</p>
    ${notes([["A", method[a]], ["B", method[b]]])}</details>`
}

function panel(pages: FeedPage[], page: FeedPage, index: number, monday: number, compare: boolean) {
  const mode = compare ? "compare" : "feed"
  const id = `${mode}-${index}`
  const link = (target: string, label: string) =>
    `<a href="#${target}"${target === id ? ' aria-current="page"' : ""}>${escapeHtml(label)}</a>`
  return `<section class="panel" id="${id}" aria-label="${escapeHtml(SOCIAL_CHANNEL_NAMES[page.channel])}">
    <div class="switcher">
      <nav aria-label="სოციალური ქსელი">${pages.map((p, i) => link(`${mode}-${i}`, SOCIAL_CHANNEL_NAMES[p.channel])).join("")}</nav>
      <nav aria-label="ხედის არჩევა">${link("feed-" + index, "რეკომენდებული ფიდი")}${link("compare-" + index, "A/B შედარება")}</nav>
    </div>
    ${compare ? comparison(page, monday, id) : recommended(page, monday, id)}
    <a class="back" href="#${id}">↑ დასაწყისში დაბრუნება</a>
  </section>`
}

function technical({ elapsedMs, calls, models, costUsd }: FeedReport) {
  const cost = costUsd == null ? "უცნობია" : costUsd.toLocaleString("en-US", {
    style: "currency", currency: "USD", maximumFractionDigits: 4,
  })
  return `<details><summary>ტექნიკური დეტალები · მხოლოდ შენთვის</summary>${notes([
    ["ხანგრძლივობა", `${(elapsedMs / 1000).toLocaleString("ka-GE")} წმ`],
    ["მოდელის გამოძახებები", String(calls)], ["მოდელები", models.join(", ")],
    ["მოდელების გამოყენების სავარაუდო ღირებულება", cost],
  ])}</details>`
}

export function feedTrialHtml(report: FeedReport): string {
  const name = escapeHtml(report.name)
  const monday = Date.parse(report.week + "T00:00:00Z")
  return `<!doctype html><html lang="ka"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow">
    <title>${name} · კვირის ფიდი · UNDA</title><style>${styles}</style></head>
  <body><header>
    <div class="row"><b class="brand">UNDA</b><span>პირადი ნახვა</span></div>
    <h1>${name}</h1><p>კვირის საცდელი ფიდი · ტექსტები და კადრების აღწერები. აქედან არაფერი გამოქვეყნდება.</p>
  </header>
  <main>${report.pages.map((page, i) =>
    panel(report.pages, page, i, monday, false) + panel(report.pages, page, i, monday, true)
  ).join("") || "<p>საჩვენებელი არხი არ არის.</p>"}</main>
  <footer>${technical(report)}</footer></body></html>`
}

// Without :has(), all panels remain reachable as an ordinary document with local anchors.
const styles = `
*{box-sizing:border-box}
:root{--ink:#1a1b15;--muted:#5e6054;--line:#d8d7cb;--paper:#f5f3eb;--lime:#d1fb63;--gap:clamp(16px,3vw,28px)}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.7 system-ui,sans-serif;overflow-wrap:anywhere}
main,footer,header>*{width:min(100% - 28px,1100px);margin-inline:auto}
header{background:var(--ink);color:white;padding:20px 0 30px}
.brand{color:var(--lime);font:1000 1.6rem/1 Arial,sans-serif;letter-spacing:-.07em}
header p,header span{color:#deded6;font-size:.9rem}
.row,.switcher,.guide,nav{display:flex;align-items:center;justify-content:space-between;gap:.5rem;flex-wrap:wrap}
h1,h2,h3,h4,p,dl,dd,ol{margin-block:0}
h1,h2,h3,h4{line-height:1.45;text-wrap:pretty}
h1{font-size:clamp(1.7rem,4vw,2.8rem);margin-block:20px 6px}
h2,h3{font-size:1rem}h3{color:var(--ink)}
p,dd,li{white-space:pre-wrap}
a,summary{color:inherit;font-weight:650;cursor:pointer;text-underline-offset:.25em}
a:hover,summary:hover{text-decoration:underline}
:focus-visible{outline:3px solid #31705d;outline-offset:3px}
main:not(:has(:target))>.panel~.panel,main:has(:target)>.panel:not(:target,:has(:target)){display:none}
.panel{scroll-margin-top:20rem}
.switcher{position:sticky;top:0;z-index:2;background:var(--paper);padding:10px 0;border-bottom:1px solid var(--line);margin-bottom:var(--gap)}
nav{gap:3px;width:100%;font-size:clamp(.78rem,3.3vw,.9rem)}
nav a,.back{padding:11px 5px;flex:auto;text-align:center;text-decoration:none;border-radius:9px}
nav [aria-current]{background:var(--ink);color:white}
nav+nav [aria-current]{color:var(--ink);background:var(--lime)}
.day,.pair>div{scroll-margin-top:9rem}
.recommended,.pair{display:grid;gap:var(--gap);align-items:start}
aside,article,.key{background:#fffefa;border:1px solid var(--line);padding:0 var(--gap);border-radius:18px}
summary{padding:14px 0;font-size:.93rem}
details+details,article details{border-top:1px solid var(--line)}
details>p,dl{padding-bottom:18px;font-size:.93rem}
dt,h4,.row{font-size:.84rem;color:var(--muted);font-weight:600}
dd{margin:3px 0 14px}dd:last-child{margin-bottom:0}
.week+.week{margin-top:38px;padding-top:24px;border-top:2px dashed #aaa99a}
.week h2{color:var(--ink)}
.calendar{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px;margin-block:14px;color:var(--muted);text-align:center}
.calendar>*{font-size:.75rem;padding:7px 0;border-radius:10px}
.calendar b{display:block;font-size:1rem;font-variant-numeric:tabular-nums}
.calendar a{background:var(--ink);color:white;text-decoration:none}
.calendar a b{color:var(--lime)}
.calendar a:hover{background:#373c2b}
article{margin-bottom:18px;padding-block:var(--gap);box-shadow:0 4px 9px #392b0b06}
.day:target>article:first-child{outline:2px solid var(--ink)}
article .row{margin-bottom:14px}
.format{background:var(--paper);border-radius:6px;padding:3px 9px;color:var(--ink)}
.caption{line-height:1.8;font-size:1.04rem}
.scenes{background:var(--paper);border-radius:12px;padding:16px;margin-top:18px;font-size:.94rem}
ol+h4{margin:14px 0 4px;padding-top:12px;border-top:1px solid var(--line)}
ol{padding-inline-start:1.65rem}
li{padding:10px 0 0 .3rem}
li::marker{font-weight:750;color:var(--muted)}
article details{margin-top:18px}
article details:not([open]) summary{padding-bottom:0}
article dl{padding-bottom:0}
.return{padding:var(--gap);color:white;background:var(--ink);border-radius:16px}
.return h3{color:var(--lime);margin-bottom:10px}
.guide{margin-bottom:var(--gap)}
.guide nav{max-width:21rem}
.guide a{border:1px solid var(--line)}
.pair>div>h2{display:inline-block;background:var(--lime);padding:5px 12px;border-radius:9px;margin-bottom:16px}
.key,footer{margin-top:var(--gap)}
.back{display:block;margin-top:12px;font-size:.92rem}
footer{padding-bottom:54px;border-top:1px solid var(--line)}
@media(min-width:50rem){
  nav{width:auto}nav a{padding-inline:14px}
  .recommended{grid-template-columns:minmax(0,1fr) minmax(270px,31%)}
  aside{grid-column:2;grid-row:1}
  .pair{grid-template-columns:repeat(2,minmax(0,1fr))}
  .guide nav{display:none}
  .day,.pair>div{scroll-margin-top:6rem}
}
@media(max-height:30rem){.switcher{position:static}}
`
