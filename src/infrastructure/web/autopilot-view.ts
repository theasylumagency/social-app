import { displayDate, isWeek, weekLabel } from "../../application/dashboard/model"

export type AutoItem = {
  id: string
  title: string
  reason: string | null
  due: Date
  state: "review" | "queued" | "held" | "sending" | "published" | "cancelled" | "unknown"
  jobId: string | null
  canApprove?: boolean
  canHold?: boolean
  approvalRevision?: string
  canRecheck?: boolean
  checking?: boolean
  week: string
}

export type AutoPanel = {
  mode: "manual" | "weekly" | "auto"
  revision: string
  online: boolean
  username: string
  brandName: string
  email: boolean
  items: AutoItem[]
}

const modes = {
  manual: "თითოეულ პოსტს შენ ამტკიცებ",
  weekly: "კვირის პოსტებს ერთად ამტკიცებ",
  auto: "ავტოპილოტი ჩართულია",
}
const labels = {
  review: "დასამტკიცებელია", queued: "დაგეგმილია", held: "შეჩერებულია", sending: "იგზავნება",
  published: "გამოქვეყნებულია", cancelled: "გაუქმებულია", unknown: "გამოქვეყნება ვერ დადასტურდა",
}
const esc = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;")
const hidden = (name: string, value: string) => `<input type="hidden" name="${name}" value="${esc(value)}">`
const optIn = (text: string) => `<label class="ap-check"><input type="checkbox" name="confirm" value="yes" required autocomplete="off"><span>${text}</span></label>`
const deferred = (item: AutoItem) => item.state === "held" || item.state === "unknown"

export const autopilotStyle = `
#autopilot{scroll-margin:1rem;padding:1rem 0;border:0}
#autopilot h3,#autopilot h4{font-size:1rem;margin:0}
#autopilot h4{margin:1.2rem 0 .35rem}
#autopilot .ap-mode{margin:.2rem 0}
#autopilot .ap-stop{border-color:var(--gold);color:var(--gold)}
#autopilot details{margin-top:.6rem}
#autopilot .ap-settings>summary{color:var(--mint)}
#autopilot .ap-settings[open]{padding:0 1rem 1rem;background:var(--surface)}
#autopilot .ap-settings[open]>summary{padding:1rem 0}
#autopilot fieldset{padding:0;margin:.85rem 0 0;border:0}
#autopilot legend{padding:0;font-weight:600}
#autopilot .ap-check{display:flex;align-items:flex-start;gap:.7rem;cursor:pointer;padding:.45rem 0;margin:.2rem 0;min-height:44px}
#autopilot .ap-check input{width:1.15rem;height:1.15rem;flex-shrink:0;margin:.2rem 0 0}
#autopilot .ap-check small{display:block;margin-top:.16rem}
#autopilot .ap-rules{border-inline-start:2px solid var(--gold);padding-inline-start:1rem;margin:1rem 0}
#autopilot ul{padding-inline-start:1.2rem;margin:.3rem 0}
#autopilot article{padding:.85rem 0}
#autopilot article:target{outline:2px solid var(--gold);outline-offset:.2rem;scroll-margin-top:2rem}
#autopilot .ap-held{border-inline-start:2px solid var(--gold);padding-inline-start:1rem}
#autopilot .ap-title{margin:.2rem 0}
#autopilot .ap-links{display:flex;align-items:center;gap:0 1.25rem;flex-wrap:wrap}
#autopilot .ap-links button{color:var(--muted)}
#autopilot .ap-week{padding:1rem;background:var(--surface);margin-bottom:1rem}
#autopilot .ap-week h4{margin-top:0}
#autopilot button.primary{margin-top:.45rem}
@media(max-width:34rem){#autopilot .secondary,#autopilot .primary,#autopilot .ap-control{width:100%}}
`

export function autopilotView(panel: AutoPanel, endpoint: string, csrf: string, notice = ""): string {
  // Only accept the local channel endpoint. Never post a session token to a URL in a post.
  if (!/^\/api\/meta\/trial\?panel=channels&brand=[^?#&\s]+$/.test(endpoint)) return ""
  const path = esc(endpoint)
  const handle = panel.username.replace(/^@/, "")
  const target = `<bdi>@${esc(handle)}</bdi>`
  const active = panel.mode !== "manual"
  const canSubmit = !!csrf && !!panel.revision
  const form = (action: string, body: string, css = "") => canSubmit ?
    `<form method="post" action="${path}" autocomplete="off" class="${css}">${hidden("csrf", csrf)}${hidden("revision", panel.revision)}${hidden("action", action)}${body}</form>` : ""

  const stop = active ? form("auto_stop", '<button type="submit" class="secondary ap-stop">გამორთე ავტომატური გამოქვეყნება</button>', "ap-control") : ""
  const option = (mode: "weekly" | "auto", title: string, body: string) =>
    `<label class="ap-check"><input type="radio" name="mode" value="${mode}" required${panel.mode === mode ? " checked" : ""}>
      <span><strong>${title}</strong><small>${body}</small></span></label>`
  const settings = !panel.online || !canSubmit ? "" :
    `<details class="ap-settings"><summary>${active ? "რეჟიმი და შეტყობინებები" : "ავტომატური გამოქვეყნების პარამეტრები"}</summary>
      <p>ეს არჩევანი მხოლოდ ${target}-ს ეხება. Instagram-ზე გამოვაქვეყნებთ ფოტოებსა და კარუსელებს, რომლებსაც გუნდი რეჟიმის ჩართვის შემდეგ მოქმედი სტრატეგიის მიხედვით მოამზადებს.</p>
      <p>პოსტს კვირის გეგმაში მითითებულ დღეს, თბილისის დროით <strong>18:00-ზე</strong> გამოვაქვეყნებთ. თუ 15 წუთზე მეტით დაგვაგვიანდა, პოსტს შევაჩერებთ.</p>
      <p class="note">პირადი მონახაზები და ძველი პოსტები რიგში არ მოხვდება. ხელახლა ჩართვისას შეჩერებული პოსტები არ აღდგება. Reel-სა და Story-ს ეს რეჟიმი არ ეხება.</p>
      ${form("auto_set", `<fieldset><legend>როგორ გამოვაქვეყნოთ?</legend>
        ${option("weekly", "კვირის დამტკიცება", "შენ ამტკიცებ მხოლოდ ნაჩვენებ სიას. მოგვიანებით დამატებულ პოსტებს ცალკე დასტური დასჭირდება.")}
        ${option("auto", "ავტოპილოტი", "UNDA პოსტებს გეგმის მიხედვით საჯაროდ გამოაქვეყნებს. თითოეული პოსტის დამტკიცება არ დაგჭირდება. გამონაკლისებს ქვემოთ ნახავ.")}
      </fieldset>
      <div class="ap-rules">
        <strong>როდის შევაჩერებთ პოსტს?</strong>
        <ul>
          <li>თუ შევნიშნავთ ფასს, ფასდაკლებას, აქციას, გარანტიას ან სხვა ფინანსურ პირობას.</li>
          <li>თუ ფაქტი გადასამოწმებელია, თემა პოლიტიკურია ან საზოგადოებისთვის მგრძნობიარეა.</li>
          <li>თუ პოსტში რეალური მომხმარებლის ამბავი ან პირადი ინფორმაციაა.</li>
          <li>თუ გეგმა ან ბრენდის წესები შეიცვალა, ან პოსტის ტონი გამოქვეყნების თარიღს არ შეეფერება.</li>
          <li>თუ შესაბამისი ფოტო აკლია, კავშირი შეფერხდა ან გუნდს შენი გადაწყვეტილება სჭირდება.</li>
        </ul>
        <p>რეკლამას არ ჩავრთავთ და დამატებით თანხას არ დავხარჯავთ.</p>
      </div>
      <p>თუ კონკრეტულ პოსტზე შენი გადაწყვეტილება დაგვჭირდება, მხოლოდ ამ პოსტს შევაჩერებთ. კაბინეტში შეგატყობინებთ მიზეზს და გეტყვით, რა უნდა გააკეთო. დანარჩენი პოსტები განრიგს მიჰყვება.</p>
      <p class="note">ვამოწმებთ ტექსტს, გუნდის შენიშვნებს და ფაილების შესაბამისობას. ფოტოზე გამოსახულ ადამიანებსა და წარწერებს ავტომატურად ვერ ვამოწმებთ. დაურთე მხოლოდ საჯაროდ გამოსაყენებელი ფოტოები.</p>
      <label class="ap-check"><input type="checkbox" name="email" value="yes"${panel.email ? " checked" : ""}>
        <span>შემატყობინე ელფოსტითაც<small>მხოლოდ ანგარიშის მფლობელის დადასტურებულ მისამართზე.</small></span></label>
      <p class="note">Instagram-ისთვის მომზადებისას ფაილის გახსნა დროებითი ბმულის მფლობელს მაქსიმუმ 30 წუთით შეეძლება. Meta-ს ვაცნობებთ, რომ მასალა AI-ით შეიქმნა.</p>
      ${active ? '<p class="warn">რეჟიმის შეცვლა გააუქმებს რიგში მყოფ პოსტებს. მხოლოდ შეტყობინების პარამეტრის შეცვლა რიგს შეინარჩუნებს.</p>' : ""}
      ${optIn(`ვადასტურებ, რომ UNDA-მ ${target}-ზე პოსტები არჩეული წესით საჯაროდ გამოაქვეყნოს.`)}
      <button class="primary" type="submit">${active ? "ცვლილებების შენახვა" : "არჩეული რეჟიმის ჩართვა"}</button>`)}
    </details>`

  function entry(item: AutoItem) {
    const title = esc(item.title || "პოსტი")
    const needsOwner = deferred(item)
    const approval = active && item.state === "held" && !!item.canApprove && !!item.jobId
    const previewLabel = approval ? "პოსტის განხილვა" : "პოსტის ნახვა"
    const stamp = Number.isFinite(item.due.getTime()) ?
      `<time datetime="${item.due.toISOString()}">${displayDate(item.due.toISOString(), {year:"numeric", hour:"2-digit"})} · თბილისი</time>` : ""
    const preview = item.jobId ? `<a href="${path}&amp;id=${esc(encodeURIComponent(item.jobId))}" aria-label="${previewLabel} · ${title}">${previewLabel} →</a>` :
      ""
    const plan = item.state === "held" && isWeek(item.week) ?
      `<a href="/cabinet?tab=week&amp;week=${item.week}">კვირის გეგმის ნახვა →</a>` : ""
    const control = (action: string, label: string) => form(action, hidden("item", item.id) +
      `<button type="submit" aria-label="${label} · ${title}">${label}</button>`)
    const link = item.state === "unknown" && /^[A-Za-z0-9_.]{1,30}$/.test(handle) ?
      `<a href="https://www.instagram.com/${handle}/" rel="noreferrer noopener" target="_blank">გადაამოწმე Instagram-ზე ↗</a>` : ""
    const reason = item.reason ? `<p>${esc(item.reason)}</p>` : ""
    const recheck = item.checking ? "<p>მიმდინარეობს გადამოწმება. შეტყობინების დახურვით გადამოწმებას გააუქმებ.</p>" :
      item.canRecheck && item.state === "held" && !item.jobId && active && panel.online ?
        form("auto_recheck",hidden("item",item.id)+optIn(panel.mode==="auto"?
          "თუ მიზეზი აღმოფხვრილია, ეს პოსტი ავტოპილოტმა მითითებულ დროს საჯაროდ გამოაქვეყნოს.":
          "თუ მიზეზი აღმოფხვრილია, პოსტი დასამტკიცებელ სიაში დაბრუნდეს.")+
          '<button type="submit" class="secondary">შესწორებული პოსტის გადამოწმება</button>') : ""
    return `<article id="item-${esc(item.id)}"${needsOwner ? ' class="ap-held"' : ""}>
      <div class="row"><small${needsOwner ? ' class="warn"' : ""}>${approval ? "შენს დასტურს ელოდება" : labels[item.state]}</small>${stamp}</div>
      <p class="ap-title"><strong><bdi>${title}</bdi></strong></p>${reason}
      ${recheck}
      ${item.state === "unknown" ? '<p>პოსტი შესაძლოა უკვე გამოქვეყნდა. მოთხოვნას აღარ გავიმეორებთ.</p>' : ""}
      <div class="ap-links">${preview}${plan}${link}
        ${active && item.state==="queued" && item.canHold ? control("auto_hold","შეაჩერე ჩემს დასტურამდე") : ""}
        ${approval ? control("auto_cancel", "არ გამოაქვეყნო ეს პოსტი") :
          needsOwner ? control("auto_ack", "შეტყობინების დახურვა") :
          item.state === "review" || item.state === "queued" ? control("auto_cancel", "რიგიდან ამოღება") : ""}
      </div>
    </article>`
  }

  const ordered = [...panel.items].sort((a,b) => a.due.getTime() - b.due.getTime())
  const alerts = ordered.filter(deferred)
  const pending = ordered.filter(i => i.state === "sending" || i.state === "queued")
  const history = ordered.filter(i => i.state === "published" || i.state === "cancelled").reverse()
  const weeks = new Map<string, AutoItem[]>()
  for (const item of ordered) {
    if (item.state !== "review") continue
    const list = weeks.get(item.week) ?? []
    list.push(item)
    weeks.set(item.week, list)
  }
  const batches = [...weeks].map(([week, items]) => {
    const valid = isWeek(week)
    const ready = valid && panel.mode === "weekly" && panel.online && canSubmit &&
      items.every(i => !!i.jobId && !i.reason && Number.isFinite(i.due.getTime()))
    return `<div class="ap-week"><h4>${valid ? weekLabel(week) : "კვირის პოსტები"} · ${items.length} პოსტი</h4>
      ${items.map(entry).join("")}
      ${ready ? form("auto_week", hidden("week", week) +
        optIn(`ვადასტურებ ამ სიაში ნაჩვენები ${items.length} პოსტის საჯაროდ გამოქვეყნებას ${target}-ზე მითითებულ დროს. ახალი პოსტები ცალკე დასტურს დაელოდება.`) +
        '<button class="primary" type="submit">კვირის პოსტების დამტკიცება</button>') : ""}
    </div>`
  }).join("")

  const status = panel.mode === "auto" && !panel.online ? "ავტოპილოტი არჩეულია" : modes[panel.mode]
  return `<section id="autopilot" aria-labelledby="ap-title">
    ${notice ? `<aside role="status">${esc(notice)}</aside>` : ""}
    <div class="row"><div><h3 id="ap-title">გამოქვეყნების რეჟიმი</h3>
      <small><bdi>${esc(panel.brandName)}</bdi> · Instagram · ${target}</small>
      <p class="ap-mode${active && panel.online ? " tag" : ""}">${status}</p></div>${stop}</div>
    ${active && panel.online && !panel.items.length ? "<p>კვირის გეგმიდან აქ გუნდის მიერ მომზადებული ახალი პოსტები გამოჩნდება.</p>" : ""}
    ${active ? `<p class="note">შეტყობინებებს მიიღებ ${panel.email ? "კაბინეტში და ელფოსტით" : "კაბინეტში"}. რეჟიმის გამორთვა გააუქმებს მთელ რიგს. უკვე გაგზავნილი მოთხოვნის უკან დაბრუნება შეუძლებელია.</p>` : ""}
    ${!panel.online ? '<p role="status" class="warn">ავტომატური გამოქვეყნება ამჟამად მიუწვდომელია.</p>' : ""}
    ${!canSubmit ? '<p role="status" class="warn">მართვისთვის განაახლე გვერდი.</p>' : ""}
    ${alerts.length ? `<h4 class="warn">შენი ყურადღება სჭირდება · ${alerts.length}</h4>
      ${active && panel.online && alerts.some(i => i.canApprove && i.state === "held" && i.jobId)
        ? '<p>შეჩერებულ პოსტს ცალკე ამტკიცებ. დანარჩენი პოსტები განრიგს მიჰყვება.</p>' : ""}
      ${alerts.some(i => !active || !i.canApprove || !i.jobId || i.state !== "held")
        ? '<p class="note">შეტყობინების დახურვა პოსტს არ გამოაქვეყნებს.</p>' : ""}${alerts.map(entry).join("")}` : ""}
    ${settings}
    ${batches}
    ${pending.length ? `<h4>გამოქვეყნების რიგი</h4>${pending.map(entry).join("")}` : ""}
    ${history.length ? `<details><summary>ისტორია · ${history.length}</summary>${history.map(entry).join("")}</details>` : ""}
  </section>`
}
