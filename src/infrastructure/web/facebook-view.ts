import type { FBPost, FBScreen } from "../meta/facebook-types"
import type { FacebookPage } from "../meta/facebook"

const esc = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;")
const hidden = (name: string, value: string) => `<input type="hidden" name="${name}" value="${esc(value)}">`
const brand = `<div class="brand"><svg width="32" height="32" aria-hidden="true" viewBox="0 0 36 36">
  <rect width="36" height="36" rx="7" fill="currentColor"/>
  <path d="M5 11q6.5-8 13-2t13-2M5 19q6.5-8 13-2t13-2M5 27q6.5-8 13-2t13-2" fill="none" stroke="#171819" stroke-width="3" stroke-linecap="round"/>
</svg>UNDA <span>Social</span></div>`

function authorizationLink(value?: string) {
  const url = value && URL.parse(value)
  if (!url || url.origin !== "https://www.facebook.com" || url.username || url.password || url.hash ||
      !/^\/v[1-9]\d*\.0\/dialog\/oauth$/.test(url.pathname)) return null
  const params = url.searchParams
  if (params.size !== 5 || !/^\d+$/.test(params.get("client_id") ?? "") ||
      !/^\d+$/.test(params.get("config_id") ?? "") || params.get("response_type") !== "code" ||
      !/^fb_[A-Za-z0-9_-]{40}$/.test(params.get("state") ?? "") ||
      params.get("redirect_uri") !== "https://app.unda.pro/api/meta/callback") return null
  return esc(url.href)
}

function permalink(post: FBPost) {
  if (post.status !== "published" || !post.postId) return null
  const parts = /^([1-9]\d*)_([1-9]\d*)$/.exec(post.postId)
  if (!parts || parts[1] !== post.page.id) return null
  const canonical = `https://www.facebook.com/${parts[1]}/posts/${parts[2]}`
  const provided = post.result?.permalink
  return provided == null || provided === canonical ? canonical : null
}

const css = `
*{box-sizing:border-box;min-width:0}
html{color-scheme:dark;--ink:#f2f3f2;--muted:#b3b7bb;--line:#383b3e;--surface:#1d1f20;--mint:#94d9c6;--gold:#f0c18e;--rose:#ffb3ab;
  font:100%/1.65 system-ui,"Noto Sans Georgian",sans-serif;color:var(--ink);background:#171819;accent-color:var(--mint);font-variant-numeric:tabular-nums}
body{width:min(90%,68rem);margin:0 auto;overflow-wrap:anywhere;padding-bottom:4rem}
header,nav,.row,.brand,.buttons,.account{display:flex;align-items:center;gap:.6rem 1.25rem;flex-wrap:wrap}
header,.row{justify-content:space-between}
header{padding:1.3rem 0;border-bottom:1px solid var(--line)}
.brand{gap:.6rem;font-weight:740;letter-spacing:.02em;font-size:1.25rem}.brand span{font-size:.875rem;font-weight:500;color:var(--muted)}
nav{gap:clamp(.75rem,3vw,2rem);margin:1.25rem 0 2rem}
a,button{color:var(--mint);font:550 .94rem/1.5 system-ui,sans-serif;cursor:pointer;min-height:44px;
  display:inline-flex;align-items:center;justify-content:center;gap:.35rem;border:0;background:none;text-decoration:none;text-align:center;padding:.45rem 0;max-width:100%}
a:hover,button:hover{text-decoration:underline;text-underline-offset:.28em}
header a,header button,nav a{color:var(--muted)}
nav a{border-bottom:2px solid transparent;padding:0 0 .3rem}
nav a[aria-current]{color:var(--ink);border-color:var(--mint)}
main{max-width:50rem;margin:clamp(1.6rem,4.5vw,3.5rem) auto 0}
main>p,.note{max-width:68ch}
h1,h2,h3{line-height:1.35;font-weight:625;letter-spacing:-.025em;text-wrap:balance}
h1{font-size:clamp(1.65rem,3.3vw,2.2rem);margin:.35rem 0 1.5rem}
h2{font-size:1.25rem;margin:0 0 .55rem}
p{margin:.2rem 0 .9rem;color:#dedfdf}strong{font-weight:620}bdi{font-weight:610}
.tag,.note,time,small{color:var(--muted);font-size:.88rem;line-height:1.6}
.tag,.good{color:var(--mint)}.warn{color:var(--gold)}.bad,.danger{color:var(--rose)}
aside{padding:.75rem 1rem;background:var(--surface);border-left:2px solid currentColor;margin:1rem 0}
section,article{padding:1.4rem 0;border-top:1px solid var(--line)}
.buttons{margin-top:1.3rem}.buttons form{max-width:100%}.buttons .note{margin:0}
.primary,.secondary,.remove{border-radius:5px;padding:.7rem 1.1rem;color:#151718;background:#ebedec;line-height:1.55}
.secondary{color:var(--ink);background:transparent;border:1px solid #606469}
.remove{background:var(--rose)}
:is(.primary,.secondary,.remove):hover{text-decoration:none;filter:brightness(.91)}
.secondary:hover{background:#2e3233}
:focus-visible{outline:3px solid var(--mint);outline-offset:4px}
.account{gap:.5rem 1rem;margin:.4rem 0 1.25rem}
.account bdi{font-size:1.125rem}.account small{display:block}
.dot{display:inline-block;height:.48rem;width:.48rem;border-radius:50%;background:currentColor;vertical-align:middle;margin-right:.55rem}
label{display:block;font-weight:540}
textarea,input[type=file]{display:block;width:100%;font:inherit;color:inherit;margin:.6rem 0}
textarea{border:1px solid #515557;background:#101213;border-radius:5px;line-height:1.65;padding:1rem;resize:vertical;min-height:11rem}
textarea:focus{border-color:var(--mint)}
input[type=file]{font-size:.9rem;line-height:1.55}
input::file-selector-button{border:1px solid #515557;background:#242628;border-radius:5px;padding:.65rem .8rem;color:inherit;cursor:pointer;font:inherit;margin-right:.8rem}
label.keep{display:flex;gap:.6rem;align-items:center;font-size:.9rem;margin:.65rem 0}
input[type=checkbox]{width:1.15rem;height:1.15rem;flex:none}
.preview{border:1px solid var(--line);background:var(--surface);padding:clamp(.9rem,4vw,1.5rem);border-radius:.6rem;margin:1rem 0 1.4rem}
.preview p,.message{white-space:pre-wrap;overflow-wrap:anywhere;unicode-bidi:plaintext;margin:0;color:var(--ink)}
.preview img{display:block;margin:1.15rem auto 0;max-width:100%;max-height:64vh;object-fit:contain}
.thumb{max-width:9rem;max-height:9rem;display:block;margin:.75rem 0}
.excerpt{margin:.7rem 0;white-space:pre-line}
dl{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));border-block:1px solid var(--line);margin:1rem 0}
dl div{padding:.9rem .8rem}dl div+div{border-left:1px solid var(--line)}
dt{font-size:.8rem;color:var(--muted);line-height:1.4}dd{margin:.25rem 0 0;font-size:1.45rem;font-weight:590}
footer{margin:2.5rem auto 0;padding-top:1rem;max-width:50rem;border-top:1px solid var(--line)}
footer a{font-size:.875rem;color:var(--muted)}
@media(max-width:43rem){
  body{width:calc(100% - 2.25rem)}header{padding:.75rem 0;gap:.3rem .7rem}
  nav{justify-content:space-between;gap:.3rem;margin:.9rem 0 1.3rem}nav a{font-size:clamp(.75rem,3.8vw,.91rem)}
  .brand{font-size:1.12rem;gap:.4rem}.brand span{display:none}
  dl{grid-template-columns:repeat(2,minmax(0,1fr))}dl div+div{border:0}dl div:nth-child(even){border-left:1px solid var(--line)}
  dl div:nth-child(n+3){border-top:1px solid var(--line)}dl div:last-child{grid-column:span 2}
  .buttons{gap:.5rem .9rem}.buttons>:is(form,.primary,.secondary),.buttons form :is(.primary,.secondary,.remove){width:100%}
}
@media(forced-colors:active){.primary,.secondary,.remove,nav a[aria-current]{border:1px solid ButtonText}}
`

// No client scripts or tracking. All user and provider strings cross an HTML
// boundary explicitly. Credentials, raw image bytes and Page grants stay server-side.
export function facebookHtml(view: FBScreen): string {
  const { tab, review, page, post } = view
  const path = review ? "/api/meta/review" : "/api/meta/trial"
  const canAct = view.path === path && Boolean(view.csrf)
  const t = (ka: string, en: string) => review ? en : ka
  const url = (tab: FBScreen["tab"], id?: string) => path + "?tab=" + tab + (id ? "&amp;id=" + encodeURIComponent(id) : "")
  const link = (to: FBScreen["tab"], label: string, cls = "", id?: string) =>
    `<a class="${cls}" href="${url(to, id)}">${label}</a>`
  const submit = (action: string, label: string, fields = "", cls = "primary") => canAct
    ? `<form method="post" action="${path}">${hidden("csrf", view.csrf)}${fields}<button class="${cls}" name="action" value="${action}">${label}</button></form>`
    : ""
  const connected = (p: FBPost) => page && page.id === p.page.id && page.businessId === p.page.businessId
  const datetime = (value: string) => {
    const date = new Date(value)
    if (!Number.isFinite(date.getTime())) return ""
    const label = new Intl.DateTimeFormat(review ? "en-GB" : "ka-GE", {
      timeZone: "Asia/Tbilisi", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).format(date)
    return `<time datetime="${date.toISOString()}">${esc(label)} · UTC+4</time>`
  }
  const tabs = {
    connections: t("კავშირები", "Connections"),
    posts: t("პოსტები", "Posts"),
    results: t("შედეგები", "Results"),
  }
  const active = tab === "results" ? tab : ["posts", "preview", "edit"].includes(tab) ? "posts" : "connections"
  const nav = (Object.keys(tabs) as Array<keyof typeof tabs>).map(k =>
    `<a href="${url(k)}"${active === k ? ' aria-current="page"' : ""}>${tabs[k]}</a>`).join("")
  const status = {
    draft: t("მონახაზი", "Draft"),
    unknown: t("გამოქვეყნება ვერ დადასტურდა", "Publication unconfirmed"),
    sending: t("იგზავნება", "Sending"),
    rejected: t("Facebook-მა პოსტი არ მიიღო", "Facebook rejected the post"),
    published: t("გამოქვეყნებულია", "Published"),
  }
  const account = (p: FacebookPage) => `<div class="account"><div><small>${t("Facebook-ის გვერდი", "Facebook Page")}</small>
    <bdi>${esc(p.name)}</bdi> <small>ID ${esc(p.id)}</small></div>
    <div><small>${t("ბიზნესპორტფელი", "Business portfolio")}</small><bdi>${esc(p.businessName)}</bdi></div></div>`
  const image = (p: FBPost, thumb = false) => p.photo
    ? `<img src="${path}?photo=${encodeURIComponent(p.id)}" alt="${t("პოსტზე დართული ფოტო", "Photo attached to this post")}"${thumb ? ' class="thumb"' : ""}>` : ""
  const content = (p: FBPost) => `<div class="preview">${account(p.page)}<p dir="auto">${esc(p.message)}</p>${image(p)}</div>`
  const privacy = t("კონფიდენციალურობა", "Privacy")
  const saveNote = review
    ? "Use your own test business and Page. This workspace is isolated from customer accounts."
    : "აირჩიე მხოლოდ The asylum Agency და UNDA-ს გვერდი. პირდაპირი კავშირის დამყარება არსებულ კავშირებს არ ცვლის."
  const details = [
    t("ბიზნესის მართვის ნებართვით მხოლოდ პორტფელსა და მის გვერდებს ვკითხულობთ. პოსტების მართვის ნებართვა მოიცავს შექმნას, რედაქტირებასა და წაშლას. UNDA მხოლოდ შენი დადასტურებით აქვეყნებს ახალ პოსტს.",
      "Business management permission allows changes. UNDA uses it only to read your portfolio and its Pages. Post permissions allow creation, editing and deletion. UNDA only creates posts you explicitly approve."),
    t("Meta-ს ნებართვა სხვა ადამიანების მასალების წაკითხვასა და კომენტარების წაშლასაც მოიცავს. UNDA მხოლოდ რეაქციებისა და კომენტარების რაოდენობას ითხოვს. ტექსტებსა და ავტორების ვინაობას არ ვითხოვთ, პოსტებსა და კომენტარებს არ ვშლით და რეკლამას არ ვუშვებთ.",
      "Meta’s user content permission allows reading other people’s content and deleting comments. UNDA requests only reaction and comment counts. We never request comment text or author details, delete posts or comments, or run ads."),
    ...(review ? ["Signing out clears UNDA’s access to your review data. Published posts remain on Facebook."] : []),
  ].map(line => `<p class="note">${line}</p>`).join("")
  const expired = `<p>${t("ამ გვერდზე წვდომა აღარ გაქვს. ხელახლა შეამოწმე კავშირი.", "This Page is unavailable. Check your connection.")}</p>
    ${link("connections", t("კავშირებზე დაბრუნება", "Back to connections"), "primary")}`
  const goPosts = link("posts", t("პოსტის მომზადება", "Create a post"), "primary")
  const connect = () => `<p>${t("დააკავშირე გვერდი, რომ მოამზადო პოსტი, გამოაქვეყნო და ნახო შედეგები.",
    "Connect a Page to prepare a post, publish it and track its results.")}</p>
    <p>${saveNote}</p>${details}
    <div class="buttons">${submit("start", t("Facebook-გვერდის დაკავშირება", "Connect Facebook Page"))}</div>`
  const cannotPublish = `<p class="note warn">${t("გამოქვეყნება ჯერ გამორთულია. შეგიძლია მონახაზის მომზადება და გადახედვა.",
    "Publishing is currently off. You can still prepare and preview a draft.")}</p>`
  const revise = (p: FBPost) => link("edit", t("რედაქტირება", "Edit draft"), "secondary", p.id)

  function composer(previous?: FBPost) {
    if (!page || !canAct) return expired
    const body = view.seed ?? previous?.message ?? ""
    return `${account(page)}
      <form method="post" enctype="multipart/form-data" action="${path}">
      ${hidden("csrf", view.csrf)}${previous ? hidden("sourceId", previous.id) : ""}
      <label for="message">${t("პოსტის ტექსტი", "Post text")}</label>
      <textarea id="message" rows="7" name="message" required dir="auto" aria-describedby="limit">
${esc(body)}</textarea>
      <p id="limit" class="note">${t("მაქსიმუმ 5 000 სიმბოლო.", "Up to 5,000 characters.")}</p>
      ${previous?.photo ? image(previous, true) + `<label class="keep"><input type="checkbox" name="keepPhoto" value="1" checked>
      ${t("დატოვე დართული ფოტო, თუ ახალს არ აირჩევ", "Keep the attached photo unless you choose a replacement")}</label>` : ""}
      <label for="photo">${t("ფოტო", "Photo")} <span class="note">${t("(სურვილისამებრ)", "(optional)")}</span></label>
      <input type="file" id="photo" name="photo" accept="image/jpeg,image/png,image/webp" aria-describedby="types">
      <p id="types" class="note">${t("JPG, PNG ან WebP, მაქსიმუმ 4 მბ.", "JPG, PNG or WebP, up to 4 MB.")}</p>
      ${view.canPublish ? "" : cannotPublish}
      <div class="buttons"><button type="submit" class="primary" name="action" value="draft">${t("პოსტის გადახედვა", "Preview post")}</button>
      <span class="note">${t("ამით მონახაზს შეინახავ. ჯერ არაფერი გამოქვეყნდება.", "This saves a draft. Nothing will be published yet.")}</span></div>
      </form>`
  }

  function preview(p: FBPost) {
    if (p.status !== "draft") return record(p, true)
    if (!connected(p)) return expired
    return `${content(p)}${view.canPublish
      ? `<p>${t("დადასტურებისთანავე ეს პოსტი საჯაროდ გამოქვეყნდება არჩეულ Facebook-გვერდზე", "Confirming will immediately publish this exact post publicly on the Facebook Page")} <bdi>${esc(p.page.name)}</bdi>.</p>`
      : cannotPublish}
      <div class="buttons">${revise(p)}
      ${view.canPublish ? submit("publish", t("ვადასტურებ, გამოაქვეყნე საჯაროდ", "Publish publicly now"), hidden("id", p.id) + hidden("pageId", p.page.id)) : ""}</div>`
  }

  function metrics(p: FBPost) {
    const result = p.result
    if (!result) return `<p class="note">${t("მონაცემები ჯერ არ მიგვიღია.", "No results have been retrieved yet.")}</p>`
    const values = [
      [t("ნახვები", "Views"), result.views], [t("უნიკალური მაყურებლები", "Unique viewers"), result.reach],
      [t("რეაქციები", "Reactions"), result.reactions], [t("კომენტარები", "Comments"), result.comments],
      [t("გაზიარებები", "Shares"), result.shares],
    ] as const
    const number = new Intl.NumberFormat(review ? "en-GB" : "ka-GE")
    const cells = values.map(([name, count]) =>
      `<div><dt>${name}</dt><dd>${count == null ? "—" : number.format(count)}</dd></div>`).join("")
    return `<dl>${cells}</dl>${values.some(([,n]) => n == null) ? `<p class="note">${t("ტირე ნიშნავს, რომ Facebook-მა ეს მაჩვენებელი არ მოგვაწოდა.", "A dash means Facebook did not provide this metric.")}</p>` : ""}
      ${p.measuredAt ? `<p class="note">${t("ბოლო განახლება", "Last updated")} · ${datetime(p.measuredAt)}</p>` : ""}`
  }

  function record(p: FBPost, full = false) {
    const published = p.status === "published"
    const draft = p.status === "draft"
    const pending = p.status === "sending" || p.status === "unknown"
    const href = permalink(p)
    const label = published ? "good" : draft ? "note" : pending ? "warn" : "bad"
    const chars = Array.from(p.message)
    const summary = chars.length > 190 ? chars.slice(0,187).join("") + "…" : p.message
    const summaryHtml = `<p class="excerpt" dir="auto">${esc(summary)}</p>`
    return `<article>
      <div class="row"><div><bdi>${esc(p.page.name)}</bdi> · <span class="${label}">${status[p.status]}</span></div>
      <small>${t("შექმნა", "Created")} · ${datetime(p.createdAt)}</small></div>
      ${full ? content(p) : summaryHtml}
      ${pending ? `<p class="warn">${t("პოსტი შესაძლოა უკვე გამოქვეყნდა. გადაამოწმე გვერდი Facebook-ზე. ამ მოთხოვნას აღარ გავიმეორებთ.",
        "The post may already be live. Check your Page on Facebook. UNDA will not send this request again.")}</p>` : ""}
      ${published && full ? metrics(p) : ""}
      <div class="buttons">
      ${draft && connected(p) ? link("preview", t("გადახედვა", "Review draft"), "secondary", p.id) : ""}
      ${published && href ? `<a href="${href}" target="_blank" rel="noreferrer noopener">${t("Facebook-ზე ნახვა", "View on Facebook")} <span aria-hidden="true">↗</span></a>` : ""}
      ${published && !full ? link("results", tabs.results) : ""}
      ${published && full && connected(p) && p.postId ? submit("refresh", t("შედეგების განახლება", "Refresh results"), hidden("id", p.id), "secondary") : ""}
      </div></article>`
  }

  function render(): [string,string] {
    switch(tab) {
      case "connections":
        if (!page) return [t("Facebook-ის გვერდის დაკავშირება", "Connect your Facebook Page"), connect()]
        return [t("გვერდი დაკავშირებულია", "Facebook Page connected"),
          `${account(page)}<p>${t("მოამზადე პოსტი და გამოქვეყნებამდე გადაამოწმე მისი ტექსტი, ფოტო და გვერდი.", "Prepare a post, then review its text, photo and destination before publishing.")}</p>
          ${view.canPublish ? "" : cannotPublish}
          <div class="buttons">${goPosts}${link("results", tabs.results)}</div>
          <section>${details}<div class="buttons">${submit("start", t("კავშირის განახლება", "Renew access"), "", "secondary")}
          ${link("disconnect", t("გვერდის გათიშვა", "Disconnect Page"), "danger")}</div></section>`]
      case "login": {
        const login = authorizationLink(view.loginUrl)
        if (!login) return [t("Facebook-ზე გადასვლა ვერ მოხერხდა", "Facebook login unavailable"), link("connections", tabs.connections, "secondary")]
        return [t("აირჩიე ბიზნესი და გვერდი", "Choose your business and Page"),
          `<p>${saveNote}</p><p>${t("Facebook-ზე მონიშნე მხოლოდ მიმდინარე ბიზნესი და მისი გვერდი. გადაამოწმე ნებართვები და დაბრუნდი UNDA-ში.",
            "Choose a current business and a Page it owns. Check the requested permissions and return to UNDA.")}</p>
          ${details}<div class="buttons"><a class="primary" href="${login}" rel="noreferrer noopener">${t("Facebook-ზე გადასვლა", "Continue to Facebook")} <span aria-hidden="true">↗</span></a>
          ${link("connections", t("უკან", "Back"))}</div>`]
      }
      case "select": {
        if (!view.key || !view.pages?.length) return [t("გვერდი ვერ ვიპოვეთ", "No eligible Page found"), expired]
        const choices = view.pages.map(p =>
          `<section>${account(p)}${submit("select", t("ამ გვერდის დაკავშირება", "Connect this Page"), hidden("key", view.key!) + hidden("pageId",p.id))}</section>`).join("")
        return [t("რომელი გვერდი დავაკავშიროთ?", "Which Page do you want to connect?"),
          `<p>${t("დაკავშირებისას UNDA შეინახავს გვერდზე წვდომის მონაცემებს დაშიფრულად. არაფერი გამოქვეყნდება.",
            "UNDA will store encrypted Page credentials when you connect. Nothing will be published.")}</p>
          ${choices}${submit("cancel",t("გაუქმება","Cancel"),hidden("key",view.key),"")}`]
      }
      case "disconnect":
        if (!page) return [tabs.connections,expired]
        return [t("გავთიშოთ გვერდი?", "Disconnect this Page?"),
          `${account(page)}<p>${t("UNDA-ში პირდაპირი კავშირი შეწყდება. გამოქვეყნებული პოსტები Facebook-ზე დარჩება. თავად ნებართვის გაუქმება Facebook-ის პარამეტრებში შეგიძლია.",
            "This removes the direct connection in UNDA. Published posts will remain on Facebook. To revoke permissions, remove UNDA in Facebook’s Business integrations.")}</p>
          <div class="buttons">${link("connections",t("გაუქმება","Cancel"),"secondary")}
          ${submit("disconnect",t("დიახ, გათიშე", "Confirm disconnect"),hidden("pageId",page.id),"remove")}</div>`]
      case "posts":
        return [page ? t("ახალი პოსტი", "New post") : tabs.posts,
          `${page ? composer() : connect()}${view.posts.length ? `<section><h2>${t("ბოლო პოსტები და მონახაზები", "Recent posts and drafts")}</h2></section>
            ${view.posts.map(p => record(p)).join("")}` : ""}`]
      case "edit":
        return [t("მონახაზის რედაქტირება", "Edit draft"),post?.status === "draft" && connected(post) ? composer(post) : expired]
      case "preview":
        return [post?.status === "draft" ? t("პოსტის გადახედვა", "Review your post") : tabs.posts,post ? preview(post) : expired]
      case "results": {
        const items = view.posts.filter(p => p.status === "published" || p.status === "unknown" || p.status === "sending")
        const needsAccess = items.some(p => connected(p) && p.status === "published" && p.result &&
          (p.result.reactions === null || p.result.comments === null))
        const reminder = needsAccess ? `<p class="note">${t("რეაქციებისა და კომენტარების რაოდენობის სანახავად შესაძლოა კავშირის განახლება დაგჭირდეს.",
          "You may need to renew Page access to see reaction and comment counts.")} ${link("connections", tabs.connections)} →</p>` : ""
        return [t("პოსტების შედეგები", "Post results"),items.length ? reminder + items.map(p => record(p,true)).join("") :
          `<p>${t("აქ ნახავ UNDA-დან პირდაპირ გამოქვეყნებული პოსტების შედეგებს.", "Results will appear here once you publish a post directly from UNDA.")}</p>
          ${page ? goPosts : link("connections",tabs.connections,"primary")}`]
      }
    }
  }

  const [title,body] = render()
  const headerAction = review
    ? '<form method="post" action="/beta/logout"><button type="submit">Sign out</button></form>'
    : '<a href="/cabinet?tab=connections">კაბინეტში დაბრუნება</a>'
  return `<!doctype html><html lang="${review?"en":"ka"}"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="referrer" content="same-origin"><meta name="robots" content="noindex,nofollow">
    <title>${title} · UNDA Social</title><style>${css}</style></head>
    <body><header>${brand}${headerAction}</header>
    <main><div class="tag">Facebook</div><nav aria-label="${t("Facebook-ის მართვა","Facebook workspace")}">${nav}</nav>
    <h1>${title}</h1>
    ${view.notice ? `<aside role="status" class="good">${esc(view.notice)}</aside>` : ""}
    ${view.error ? `<aside role="alert" class="bad">${esc(view.error)}</aside>` : ""}
    ${body}</main>
    <footer><a href="https://unda.pro/privacy" rel="noreferrer noopener">${privacy}</a></footer></body></html>`
}
