import type { FBVisual } from "../meta/facebook-types"
import type { Job } from "../postgres/channel-store"
import { autopilotStyle, autopilotView, type AutoPanel } from "./autopilot-view"

export type ChannelScreen = {
  brandId: string
  pageName: string
  expected: string
  connected: boolean
  available: boolean
  stories: boolean
  csrf: string
  confirm: string
  reels: { id: string; label: string }[]
  visuals: FBVisual[]
  jobs: Job[]
  job: Job | null
  slots: number
  notice: string
  autopilot?: { panel: AutoPanel; csrf: string; notice?: string; approvalCsrf?: string }
  managed?: boolean
}

const esc = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;")
const hidden = (key: string, value: string) => `<input type="hidden" name="${key}" value="${esc(value)}">`
const query = (value: string) => esc(encodeURIComponent(value))
const brand = `<div class="brand"><svg width="32" height="32" aria-hidden="true" viewBox="0 0 36 36">
  <rect width="36" height="36" rx="7" fill="currentColor"/>
  <path d="M5 11q6.5-8 13-2t13-2M5 19q6.5-8 13-2t13-2M5 27q6.5-8 13-2t13-2" fill="none" stroke="#171819" stroke-width="3" stroke-linecap="round"/>
</svg>UNDA <span>Social</span></div>`
const style = `
*{box-sizing:border-box;min-width:0}
html{color-scheme:dark;--ink:#f2f3f2;--muted:#b3b7bb;--line:#383b3e;--surface:#1d1f20;--mint:#94d9c6;--gold:#f0c18e;
  font:100%/1.65 system-ui,"Noto Sans Georgian",sans-serif;color:var(--ink);background:#171819;accent-color:var(--mint);font-variant-numeric:tabular-nums}
body{width:min(90%,68rem);margin:0 auto;overflow-wrap:anywhere;padding-bottom:4rem}
header,.row,.brand,.actions{display:flex;align-items:center;gap:.65rem 1.2rem;flex-wrap:wrap}
header,.row{justify-content:space-between}header{padding:1.25rem 0;border-bottom:1px solid var(--line)}
.brand{gap:.6rem;font-weight:740;letter-spacing:.02em;font-size:1.25rem}
a,button,summary{color:var(--mint);font:550 .94rem/1.5 system-ui,sans-serif;cursor:pointer;min-height:44px;
  border:0;background:none;text-decoration:none;padding:.65rem 0;max-width:100%}
a,button{display:inline-flex;align-items:center;justify-content:center;text-align:center}
a:hover,button:hover,summary:hover{text-decoration:underline;text-underline-offset:.28em}
header a,small,.brand span,time,.note,figcaption,dt{color:var(--muted);font-size:.88rem;font-weight:450}
main{max-width:50rem;margin:clamp(1.25rem,4vw,3rem) auto 0}
h1,h2,h3{line-height:1.35;font-weight:625;letter-spacing:-.025em;text-wrap:balance}
h1{font-size:clamp(1.6rem,3.3vw,2.15rem);margin:.4rem 0 1rem}
h2{font-size:1.2rem;margin:0 0 .6rem}p{margin:.2rem 0 .9rem;color:#dedfdf}strong,bdi{font-weight:610}
.tag,aside{color:var(--mint)}.warn{color:var(--gold)}
aside{padding:.8rem 1rem;background:var(--surface);border-left:2px solid currentColor;margin:1rem 0}
section,article,details{padding:1.3rem 0;border-top:1px solid var(--line)}
details{padding:.35rem 0}details[open]{padding-bottom:1rem}summary{color:var(--ink)}
.actions{margin-top:1rem}.primary,.secondary{border-radius:5px;padding:.7rem 1.1rem;color:#151718;background:#ebedec;line-height:1.55}
.secondary{color:var(--ink);background:transparent;border:1px solid #606469}
:is(.primary,.secondary):hover{text-decoration:none;filter:brightness(.91)}.secondary:hover{background:#2e3233}
:focus-visible{outline:3px solid var(--mint);outline-offset:4px}
select,textarea{display:block;width:100%;font:inherit;background:#131415;color:inherit;border:1px solid #606469;border-radius:5px;margin:.3rem 0 1rem;padding:.6rem}
textarea{resize:vertical;min-height:6.5rem}label{display:block;font-size:.95rem;margin-top:.7rem}
figure,dd{margin:0}.gallery,.slides,dl{display:grid;gap:1rem;margin:1rem 0;grid-template-columns:repeat(auto-fit,minmax(min(100%,13rem),1fr))}
.gallery,dl{grid-template-columns:repeat(auto-fill,minmax(min(100%,7.5rem),1fr));gap:.7rem}
img,video{display:block;object-fit:contain;max-width:100%;margin:0 auto;border-radius:.35rem;background:#101213;max-height:62vh}
.gallery img{width:100%;aspect-ratio:1}.slides img{width:100%;max-height:45vh}figcaption{margin-top:.3rem}
.caption{white-space:pre-wrap;margin:1rem 0}.excerpt{margin:.5rem 0}dd{font-size:1.25rem;font-weight:600}
@media(max-width:34rem){.actions form,.actions button{width:100%}.slides{grid-template-columns:1fr}}
`

const platform = (job: Job) => job.channel === "instagram" ? "Instagram" : "Facebook"
const labels: Record<string, string> = { reel: "Reel", image: "ფოტო", carousel: "კარუსელი", story: "ფოტო Story", video_story: "ვიდეო Story" }
const states: Record<string, string> = {
  draft: "მონახაზი", preparing: "მზადდება", waiting: "ელოდება შემოწმებას", processing: "მუშავდება",
  publishing: "იგზავნება", published: "გამოქვეყნებულია", unknown: "გამოქვეყნება ვერ დადასტურდა", failed: "მოთხოვნა ვერ შესრულდა",
}
const time = (value: Date) => {
  if (!Number.isFinite(value.getTime())) return ""
  const date = new Intl.DateTimeFormat("ka-GE", { timeZone: "Asia/Tbilisi", day: "numeric", month: "short",
    year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(value)
  return `<time datetime="${value.toISOString()}">${esc(date)} · თბილისი</time>`
}
function publicLink(job: Job) {
  const url = job.permalink
  if (job.state !== "published" || !url || !job.media_id) return ""
  const allowed = job.channel === "facebook"
    ? /^[1-9]\d{0,31}$/.test(job.media_id) && url === "https://www.facebook.com/reel/" + job.media_id + "/"
    : /^https:\/\/(?:www\.)?instagram\.com\/(?:(?:reel|p|tv)\/[A-Za-z0-9_-]{1,100}|stories\/[A-Za-z0-9_.]{1,30}\/\d{1,32})\/?$/.test(url)
  return allowed ? `<a href="${esc(url)}" target="_blank" rel="noreferrer noopener">${platform(job)}-ზე ნახვა ↗</a>` : ""
}
function results(job: Job) {
  if (job.state !== "published" || !job.results) return ""
  const metrics: [string,string][] = [["views", job.channel === "facebook" ? "დაკვრები" : "ნახვები"], ["reach", "მიღწევა"], ["shares", "გაზიარებები"]]
  if (job.channel === "instagram" && !["story", "video_story"].includes(job.kind)) {
    metrics.push(["likes", "მოწონებები"], ["comments", "კომენტარები"], ["saved", "შენახვები"])
  }
  if (job.channel === "facebook") metrics.push(["reactions", "რეაქციები"], ["comments", "კომენტარები"])
  const entries = metrics.map(([key, label]) => {
    const n = job.results?.[key]
    const count = typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? String(n) : "—"
    return `<div><dt>${label}</dt><dd>${count}</dd></div>`
  })
  return `<section><h2>შედეგები</h2>${job.measured_at ? time(job.measured_at) : ""}<dl>${entries.join("")}</dl>
    <small>${job.channel === "facebook" ? "დაკვრებში განმეორებითი დაკვრებიც შედის. მიღწევა ადამიანების სავარაუდო რაოდენობაა. " : ""}ტირე ნიშნავს, რომ მონაცემი მიუწვდომელია.</small></section>`
}

export function channelView(input: ChannelScreen): string {
  const v = input
  const rawPath = "/api/meta/trial?panel=channels&brand=" + encodeURIComponent(v.brandId)
  const path = esc(rawPath)
  const href = (job: Job) => path + "&amp;id=" + query(job.id)
  const endpoint = (action: string, label: string, fields = "", css = "secondary") => {
    const key = action === "approve" || action === "publish" ? v.confirm : v.csrf
    if (!key) return ""
    return `<form method="post" action="${path}">${hidden("csrf", key)}${hidden("action", action)}${fields}
      <button class="${css}" type="submit">${label}</button></form>`
  }
  const target = v.expected ? "@" + esc(v.expected) : "Instagram"
  const hasIg = v.connected && !!v.expected
  const hasFb = !!v.pageName
  const options = v.visuals.map((item, i) => `<option value="${esc(item.id)}">№${i + 1} · ${esc(item.ratio)} · ${esc(item.label)}</option>`).join("")
  const images = (count: number) => Array.from({ length: count }, (_, i) =>
    `<label>${count === 1 ? "ფოტო" : "ბარათი " + (i + 1) + (i > 1 ? " · სურვილისამებრ" : "")}
      <select name="image"${i < 2 ? " required" : ""}><option value="">აირჩიე ფოტო</option>${options}</select></label>`).join("")
  const reel = `<label>ვიდეო<select name="reel" required><option value="">აირჩიე ვიდეო</option>${v.reels.map(r =>
    `<option value="${esc(r.id)}">${esc(r.label)}</option>`).join("")}</select></label>`
  const caption = `<label>აღწერა · 2 200 სიმბოლომდე<textarea name="caption" rows="4" maxlength="2200" dir="auto"></textarea></label>`
  const draft = (format: string, title: string, controls: string, open = false) =>
    `<details name="format"${open ? " open" : ""}><summary>${title}</summary>
      ${endpoint("draft", "მონახაზის ნახვა", hidden("format", format) + controls, "primary")}</details>`

  function compose() {
    const gallery = `<details><summary>შენი ფოტოები · ${v.visuals.length}</summary><div class="gallery">${v.visuals.map((item, i) =>
      `<figure><img loading="lazy" src="/cabinet/brand?visual=asset&amp;id=${query(item.id)}" alt="${esc(item.label)}">
        <figcaption>№${i + 1} · ${esc(item.ratio)}</figcaption></figure>`).join("")}</div></details>`
    const permissionNote = '<p class="note">Meta-ში UNDA მოითხოვს გვერდების ნახვის, Instagram-ზე გამოქვეყნებისა და სტატისტიკის წაკითხვის უფლებებს. ბიზნესის მართვის უფლება პორტფელის მართვის ფართო წვდომასაც მოიცავს. მონიშნე მხოლოდ შესაბამისი ბიზნესი, გვერდი და ანგარიში.</p>'
    const manage = hasIg
      ? `<details><summary>კავშირის მართვა</summary><p>გათიშვისას UNDA აღარ გამოიყენებს Instagram-ის ამ კავშირს. Meta-ში წვდომის გაუქმება ცალკე შეგიძლია.</p>
        ${v.available ? permissionNote : ""}
        <div class="actions">${endpoint("verify","კავშირის შემოწმება")}${v.available ? endpoint("connect", "კავშირის განახლება") : ""}${endpoint("disconnect", "Instagram-ის გათიშვა")}</div></details>`
      : v.available && hasFb && v.expected
        ? `<p>გააგრძელე გვერდთან <bdi>${esc(v.pageName)}</bdi> დაკავშირებული ანგარიშით <bdi>${target}</bdi>.</p>${permissionNote}
          ${endpoint("connect", "Instagram-ის დაკავშირება")}`
        : `<p class="note">${hasFb ? "Instagram-ის დაკავშირება ჯერ ხელმისაწვდომი არ არის." : "ჯერ დააკავშირე Facebook-ის გვერდი."}</p>`
    return `<p>აირჩიე არხი და ფორმატი. შენს დასტურამდე მონახაზი პირადია.</p>
      <section><h2>Facebook · ${hasFb ? esc(v.pageName) : "გვერდი არ არის დაკავშირებული"}</h2>
      ${!hasFb ? '<a href="/cabinet?tab=connections">კავშირების მართვა</a>' : v.reels.length
        ? draft("facebook-reel", "Reel", reel + caption, !hasIg) : "<p class='note'>მზა ვიდეო ჯერ არ გაქვს.</p>"}</section>
      <section id="instagram"><div class="row"><h2>Instagram${v.expected ? " · " + target : ""}</h2>${hasIg ? '<span class="tag">დაკავშირებულია</span>' : ""}</div>
      ${v.autopilot ? autopilotView(v.autopilot.panel, rawPath, v.autopilot.csrf, v.autopilot.notice) : ""}
      ${hasIg ? `${v.visuals.length ? gallery : ""}
        ${v.visuals.length ? draft("instagram-image", "ფოტო", images(1) + caption) : ""}
        ${v.visuals.length >= 2 ? draft("instagram-carousel", "კარუსელი", "<p>აირჩიე განსხვავებული ფოტოები სასურველი თანმიმდევრობით.</p>" +
          images(Math.min(5, v.visuals.length)) + caption) : ""}
        ${v.reels.length ? draft("instagram-reel", "Reel", reel + caption) : ""}
        ${v.stories && v.visuals.length ? draft("instagram-story", "ფოტო Story", images(1) + hidden("caption", "")) : ""}
        ${v.stories && v.reels.length ? draft("instagram-video_story", "ვიდეო Story", reel + hidden("caption", "")) : ""}
        ${!v.visuals.length && !v.reels.length ? "<p>ჯერ არ გაქვს მზა ფოტო ან ვიდეო.</p>" : ""}` : ""}
      ${manage}</section>`
  }

  function summary(job: Job) {
    const text = [...job.caption]
    return `<article><div class="row"><a href="${href(job)}">${platform(job)} · ${labels[job.kind]} · ${esc(job.label)} →</a>
      <span>${states[job.state]}</span></div>${job.caption ? `<p class="excerpt" dir="auto">${esc(text.slice(0, 120).join(""))}${text.length > 120 ? "…" : ""}</p>` : ""}
      ${time(job.created_at)}</article>`
  }

  function preview(job: Job) {
    const ig = job.channel === "instagram"
    const movie = job.kind === "reel" || job.kind === "video_story"
    const story = job.kind === "story" || job.kind === "video_story"
    const ready = Number.isInteger(v.slots) && (job.kind === "carousel" ? v.slots >= 2 && v.slots <= 5 : v.slots === 1)
    const src = href(job) + "&amp;slot="
    const media = !ready ? '<p class="warn">ფაილის ნახვა ვერ მოხერხდა.</p>' : movie
      ? `<video controls playsinline preload="metadata" src="${src}0" aria-label="ვიდეოს გადახედვა"></video>`
      : `<div class="${job.kind === "carousel" ? "slides" : ""}">${Array.from({ length: v.slots }, (_, i) =>
        `<figure><img src="${src}${i}" alt="${labels[job.kind]} · ${i + 1}">
        ${job.kind === "carousel" ? `<figcaption>ბარათი ${i + 1}</figcaption>` : ""}</figure>`).join("")}</div>`
    const fields = hidden("id", job.id)
    const refresh = (label: string) => endpoint("refresh", label, fields)
    const connected = ig ? hasIg : hasFb
    const confirm = ready && connected && (!story || v.stories) && !!v.confirm
    const unavailable = ig && ready && connected && !v.confirm
      ? '<p class="note">ამ ეტაპზე Instagram-ზე გაგზავნა მიუწვდომელია.</p>'
      : '<p class="warn">დადასტურება მიუწვდომელია. გადაამოწმე კავშირი და გახსენი მონახაზი თავიდან.</p>'
    const destination = `<bdi>${esc(job.label)}</bdi>`
    const publicWarning = `<aside class="warn">${platform(job)}-ზე ${destination} ამ ${story ? "Story-ს საჯაროდ 24 საათით" : "მასალას საჯაროდ"} გამოაქვეყნებს. Meta-ს მივუთითებთ, რომ მასალა AI-ით შეიქმნა. რეკლამა არ ჩაირთვება.</aside>`
    const auto = v.autopilot
    const held = v.managed && ig && job.state === "draft" && (job.kind === "image" || job.kind === "carousel") &&
      auto && auto.panel.mode !== "manual" && auto.panel.items.find(i => i.jobId === job.id && i.state === "held" && i.canApprove)
    let controls = ""
    if (held && auto) {
      const when = time(held.due)
      const approve = ready && connected && auto.panel.online && auto.approvalCsrf && held.approvalRevision &&
        held.reason && when && job.label === "@" + auto.panel.username.replace(/^@/, "") && job.label === "@" + v.expected
        ? `<form method="post" action="${path}" autocomplete="off">
            ${hidden("csrf",auto.approvalCsrf)}${hidden("action","auto_approve")}${hidden("revision",held.approvalRevision)}
            ${hidden("item",held.id)}${hidden("job",job.id)}
            <p class="note">Meta-ს მივუთითებთ, რომ მასალა AI-ით შეიქმნა. რეკლამა არ ჩაირთვება.</p>
            <label class="ap-check"><input type="checkbox" name="confirm" value="yes" required autocomplete="off">
              <span>შევამოწმე შენიშვნა და ვადასტურებ ამ პოსტის საჯაროდ გამოქვეყნებას ${destination}-ზე მითითებულ დროს.</span></label>
            <button class="primary" type="submit">მხოლოდ ამ პოსტის დამტკიცება</button>
          </form>` : unavailable
      const decline = auto.csrf && auto.panel.revision ?
        `<form method="post" action="${path}">${hidden("csrf",auto.csrf)}${hidden("action","auto_cancel")}
          ${hidden("revision",auto.panel.revision)}${hidden("item",held.id)}
          <button type="submit">არ გამოაქვეყნო ეს პოსტი</button></form>` : ""
      controls = `<div id="autopilot"><h3>${esc(held.title || "პოსტი")}</h3>
        <p>გამოქვეყნების დრო · ${when}</p>
        <aside class="warn">${esc(held.reason || "გადაამოწმე პოსტი.")}</aside>
        <p>შენს დასტურამდე ეს პოსტი არ გამოქვეყნდება. შენი გადაწყვეტილება სხვა პოსტებს არ შეეხება.</p>
        ${approve}${decline}</div>`
    } else if (v.managed && job.state !== "published") {
      controls = `<p>ამ პოსტს კვირის გეგმიდან ვმართავთ. <a href="${path}#autopilot">სტატუსი და მართვა →</a></p>`
    } else if (job.state === "draft") {
      controls = !confirm ? unavailable : ig
        ? `<aside class="warn">მომზადებისას Instagram-ს ფაილებს დროებითი ბმულით გადავცემთ. ბმულის მქონე ნებისმიერ ადამიანს ფაილის გახსნა მაქსიმუმ 30 წუთით შეეძლება. გამოქვეყნებას ცალკე დაადასტურებ.</aside>
          ${endpoint("approve", "Instagram-ისთვის მომზადება", fields, "primary")}`
        : publicWarning + endpoint("approve", "Facebook-ზე საჯაროდ გამოქვეყნება", fields, "primary")
    } else if (ig && job.state === "waiting") {
      controls = !connected ? unavailable : `<p>შეამოწმე, დაამუშავა თუ არა Instagram-მა მასალა. სტატუსის შემოწმება პოსტს არ გამოაქვეყნებს.</p>
        ${refresh("სტატუსის შემოწმება")}${job.container_id ? confirm ? publicWarning +
          endpoint("publish", "Instagram-ზე საჯაროდ გამოქვეყნება", fields, "primary") : unavailable : ""}`
    } else if (job.state === "unknown" || job.state === "processing") {
      controls = `<p class="warn">${job.state === "unknown"
        ? "მასალა შესაძლოა უკვე გამოქვეყნდა. გადაამოწმე უშუალოდ გვერდზე. მოთხოვნას აღარ გავიმეორებთ."
        : "Facebook ვიდეოს ამუშავებს. გამოქვეყნება ჯერ არ დადასტურებულა."}</p>
        ${!ig && connected && job.media_id ? refresh("სტატუსის შემოწმება") : ""}`
    } else if (job.state === "published") {
      controls = `<div class="actions">${publicLink(job)}${connected && job.media_id ? refresh("შედეგების განახლება") : ""}</div>`
    } else if (job.state === "preparing" || job.state === "publishing") {
      controls = `<p>მოთხოვნა მუშავდება. მოგვიანებით ხელახლა გახსენი ეს გვერდი.</p>`
    }
    return `<div class="row"><h2>${destination}</h2><span>${held ? "შენს დასტურს ელოდება" : states[job.state]}</span></div>
      <p class="note">შექმნა · ${time(job.created_at)}</p>${media}
      ${job.caption ? `<p class="caption" dir="auto">${esc(job.caption)}</p>` : ""}
      <section>${controls}</section>${results(job)}`
  }

  const title = v.job ? platform(v.job) + " · " + labels[v.job.kind] : "პუბლიკაციები"
  return `<!doctype html><html lang="ka"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="referrer" content="same-origin"><meta name="robots" content="noindex,nofollow">
    <title>${title} · UNDA Social</title><style>${style}${v.autopilot ? autopilotStyle : ""}</style></head><body>
    <header>${brand}<a href="/cabinet?tab=connections">კაბინეტში დაბრუნება</a></header><main>
    ${v.job ? `<a href="${path}${v.managed ? "#autopilot" : ""}">← ${v.managed ? "გამოქვეყნების რეჟიმი" : "ყველა პუბლიკაცია"}</a>` : '<span class="tag">Facebook · Instagram</span>'}
    <h1>${title}</h1>${v.notice ? `<aside role="status">${esc(v.notice)}</aside>` : ""}
    ${v.job ? preview(v.job) : compose() + (v.jobs.length ? `<section><h2>ბოლო პუბლიკაციები</h2>${v.jobs.map(summary).join("")}</section>` : "")}
    </main></body></html>`
}
