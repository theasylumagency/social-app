import type { FBCard, FBPost, FBScreen } from "../meta/facebook-types"
import { storyPermalink, type FacebookPage } from "../meta/facebook"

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

// A Story receipt and Business Suite content ID can differ. Only a recognized
// public Story card permalink can supply the latter. Fall back to the Page's
// content list if Facebook changes its URL format.
function storyReport(pageId: string, value: unknown) {
  const fallback = "https://business.facebook.com/latest/insights/content?asset_id=" + pageId
  const link = storyPermalink(value)
  if (!link) return fallback
  const card = decodeURIComponent(new URL(link).pathname.split("/")[3] ?? "")
  if (!/^[A-Za-z0-9+/]{1,64}={0,2}$/.test(card)) return fallback
  const bytes = Buffer.from(card,"base64")
  if (bytes.toString("base64").replace(/=+$/, "") !== card.replace(/=+$/, "")) return fallback
  const content = /^S:_ISC:([1-9]\d{0,31})$/.exec(bytes.toString("utf8"))
  return content ? "https://business.facebook.com/latest/insights/object_insights/?asset_id=" + pageId +
    "&content_id=" + content[1] : fallback
}

function storyEnd(post: FBPost) {
  if (!post.story || post.status !== "published" || !post.publishedAt) return null
  const end = new Date(Date.parse(post.publishedAt) + 24 * 60 * 60 * 1000)
  return Number.isFinite(end.getTime()) ? end : null
}

function permalink(post: FBPost) {
  if (post.status !== "published" || !post.postId) return null
  const parts = /^([1-9]\d*)_([1-9]\d*)$/.exec(post.postId)
  if (!parts || parts[1] !== post.page.id) return null
  const provided = post.result?.permalink
  // A Page Story receipt is not a feed permalink.
  if (post.story) {
    const end = storyEnd(post)
    return end && end.getTime() > Date.now() ? storyPermalink(provided) : null
  }
  const canonical = `https://www.facebook.com/${parts[1]}/posts/${parts[2]}`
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
.page-choice{padding:.85rem 0}.page-choice+.page-choice{border-top:1px solid var(--line)}
.page-choice small{display:block}.page-choice form{max-width:100%}
.page-choice button span{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.dot{display:inline-block;height:.48rem;width:.48rem;border-radius:50%;background:currentColor;vertical-align:middle;margin-right:.55rem}
label{display:block;font-weight:540}
textarea,input[type=file]{display:block;width:100%;font:inherit;color:inherit;margin:.6rem 0}
textarea{border:1px solid #515557;background:#101213;border-radius:5px;line-height:1.65;padding:1rem;resize:vertical;min-height:11rem}
textarea:focus{border-color:var(--mint)}
input[type=file]{font-size:.9rem;line-height:1.55}
input::file-selector-button{border:1px solid #515557;background:#242628;border-radius:5px;padding:.65rem .8rem;color:inherit;cursor:pointer;font:inherit;margin-right:.8rem}
label.keep{display:flex;gap:.6rem;align-items:center;font-size:.9rem;margin:.65rem 0}
input[type=checkbox]{width:1.15rem;height:1.15rem;flex:none}
.formats{display:flex;gap:.2rem;border:1px solid var(--line);border-radius:.5rem;padding:.25rem;margin:1.5rem 0}
.formats a{flex:1;padding:.45rem;color:var(--muted);font-size:.9rem;border-radius:.3rem}
.formats a[aria-current]{background:#2c3734;color:var(--mint)}
fieldset{margin:0;padding:1rem;border:1px solid var(--line);border-radius:.55rem}
legend,summary{font-weight:600}legend{padding:0 .4rem}summary{cursor:pointer;min-height:44px;padding:.55rem 0}
details{margin:.8rem 0}details[open] summary{color:var(--mint)}
input:is([type=text],[type=url],[type=datetime-local]),select{
  display:block;background:#101213;border:1px solid #515557;color:inherit;border-radius:5px;
  padding:.6rem .7rem;font:inherit;width:100%;max-width:100%;min-height:44px;margin:.4rem 0 .8rem}
input[type=datetime-local]{max-width:22rem}
.schedule{margin:1.5rem 0 0;padding-top:1.2rem;border-top:1px solid var(--line)}
.schedule .note{margin:.25rem 0}.schedule time{display:block;color:var(--mint);font-size:1.1rem;font-weight:600}
.gallery,.cards,.fields{display:grid;gap:1rem;margin:1rem 0;grid-template-columns:repeat(auto-fit,minmax(min(100%,16rem),1fr))}
.gallery{grid-template-columns:repeat(auto-fill,minmax(min(100%,7.5rem),1fr));gap:.7rem}
figure{margin:0}.gallery img,.cards img{display:block;width:100%;border-radius:.35rem;aspect-ratio:1;object-fit:cover;margin:0;background:#101213}
.gallery img{object-fit:contain}.gallery figcaption{font-size:.82rem;color:var(--muted)}
.cards figure{background:#111314;border:1px solid var(--line);border-radius:.45rem;overflow:hidden}
.cards figcaption{padding:.6rem .8rem}.cards small,.cards bdi{display:block}
.cards small{font-size:.8rem}.cards{grid-template-columns:repeat(auto-fit,minmax(min(100%,13rem),1fr));margin:1.25rem 0 0}
.fields{align-items:start}.fields details{margin:0}.fields .thumb{width:6rem;aspect-ratio:1;object-fit:cover;border-radius:.3rem}
.preview{border:1px solid var(--line);background:var(--surface);padding:clamp(.9rem,4vw,1.5rem);border-radius:.6rem;margin:1rem 0 1.4rem}
.preview p,.message{white-space:pre-wrap;overflow-wrap:anywhere;unicode-bidi:plaintext;margin:0;color:var(--ink)}
.preview img{display:block;margin:1.15rem auto 0;max-width:100%;max-height:64vh;object-fit:contain}
.preview .cards img{margin:0;max-height:none;object-fit:cover}
.story-choice{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,8rem),1fr));gap:.75rem}
.story-choice label{cursor:pointer;background:#101213;border:2px solid transparent;border-radius:.55rem;padding:.4rem}
.story-choice img{width:100%;aspect-ratio:1;object-fit:contain;display:block;border-radius:.25rem}
.story-choice span{display:flex;gap:.35rem;align-items:center;padding:.35rem .2rem 0;font-size:.85rem}
.story-choice label:has(:checked){border-color:var(--mint);background:#243632;color:var(--mint)}
.story-choice input,.story-upload input[type=radio]{width:1.1rem;height:1.1rem;margin:0;flex:none}
.story-upload{margin:1.25rem 0 0}.story-upload label{display:flex;align-items:center;gap:.5rem}
.story-stage{display:grid;grid-template-columns:minmax(0,19rem) minmax(0,1fr);align-items:center;gap:clamp(1.25rem,4vw,2.5rem);margin:1rem 0}
.story-frame{margin:0 auto;width:min(100%,19rem,39vh)}
.story-frame img{display:block;width:100%;aspect-ratio:9/16;object-fit:contain;border-radius:.7rem;background:#101213}
.story-frame figcaption{text-align:center;font-size:.8rem;color:var(--muted);margin-top:.5rem}
.story-stage .keep{min-height:44px;padding:.8rem;margin:1.1rem 0;border-block:1px solid var(--line)}
.story-stage .primary{width:100%}.story-stage .secondary{margin-top:.65rem;width:100%}
.story-history{display:flex;align-items:center;flex-wrap:wrap;gap:.75rem 1.25rem}
.story-history .thumb{max-height:11rem;border-radius:.35rem}
.thumb{max-width:9rem;max-height:9rem;display:block;margin:.75rem 0}
.excerpt{margin:.7rem 0;white-space:pre-line}
dl{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));border-block:1px solid var(--line);margin:1rem 0}
dl.story-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}dl.story-metrics div:last-child{grid-column:auto}
dl div{padding:.9rem .8rem}dl div+div{border-left:1px solid var(--line)}
dt{font-size:.8rem;color:var(--muted);line-height:1.4}dd{margin:.25rem 0 0;font-size:1.45rem;font-weight:590}
footer{margin:2.5rem auto 0;padding-top:1rem;max-width:50rem;border-top:1px solid var(--line)}
footer a{font-size:.875rem;color:var(--muted)}
@media(max-width:43rem){
  body{width:calc(100% - 2.25rem)}header{padding:.75rem 0;gap:.3rem .7rem}
  nav{justify-content:space-between;gap:.3rem;margin:.9rem 0 1.3rem}nav a{font-size:clamp(.75rem,3.8vw,.91rem)}
  .brand{font-size:1.12rem;gap:.4rem}.brand span{display:none}
  .formats a{font-size:clamp(.75rem,3.3vw,.9rem);padding:.3rem .14rem}
  .story-stage{grid-template-columns:1fr;gap:1rem}.story-frame{max-width:30vh}
  dl{grid-template-columns:repeat(2,minmax(0,1fr))}dl div+div{border:0}dl div:nth-child(even){border-left:1px solid var(--line)}
  dl div:nth-child(n+3){border-top:1px solid var(--line)}dl div:last-child{grid-column:span 2}
  .buttons{gap:.5rem .9rem}.buttons>:is(form,.primary,.secondary),.buttons form :is(.primary,.secondary,.remove){width:100%}
}
@media(forced-colors:active){.primary,.secondary,.remove,nav a[aria-current]{border:1px solid ButtonText}}
.research main{max-width:56rem}
.research header>span{color:var(--muted);font-size:.92rem}
.research .tag{margin-bottom:1rem}
.research h1{margin-bottom:1rem}
.research main>section{
  border:1px solid #354741;border-radius:1rem;margin:1.4rem 0 .8rem;
  background:linear-gradient(115deg,#20322d,#181f1e);padding:clamp(1rem,4vw,2rem)
}
.research .account{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(15rem,100%),1fr));gap:.8rem 1.5rem}
.research .account bdi{display:block;font-size:1.24rem}
.research .primary{background:#c2f3e2;color:#102d25;border-radius:.55rem}
@media(max-width:36rem){.research button{width:100%}}
.connection-view{max-width:42rem}
.connection-view .tag{margin:0 0 .45rem;color:var(--muted)}
.connection-view .tag bdi{color:var(--ink)}
.connection-view h1{display:flex;align-items:baseline;gap:.35em;font-size:clamp(1.35rem,5.5vw,2rem);margin:0 0 1.25rem}
.connection-view h1 svg{width:1em;height:1em;flex:none;align-self:flex-start;margin-top:.16em;color:var(--mint)}
.connection-view .page-identity{
  display:grid;grid-template-columns:auto minmax(0,1fr);gap:0 clamp(.8rem,2vw,1.1rem);
  align-items:start;background:var(--surface);border:1px solid var(--line);border-radius:1rem;
  padding:clamp(1rem,3vw,1.45rem);margin:0 0 1.25rem
}
.page-identity>svg{width:clamp(2.25rem,8vw,3rem);height:auto;margin-top:.23rem}
.connection-view .page-identity h2{margin:.1rem 0 .45rem}
.connection-view .page-identity h2 bdi{font-size:clamp(1.2rem,4vw,1.5rem)}
.connection-view .page-identity p{font-size:.97rem;color:var(--muted);margin:0;text-wrap:pretty}
.connection-view .page-identity p bdi{display:inline;font:inherit;color:var(--ink)}
.page-identity details{margin:.3rem 0 -.45rem;color:var(--muted);font-size:.88rem}
.page-identity summary{font-weight:500}
.page-identity details[open]{margin-bottom:0}
.page-identity details span[dir]{display:inline-block;color:var(--ink);max-width:100%}
.connection-view .buttons{margin-top:1.1rem}
.connection-view .buttons :is(.primary,.secondary){border-radius:.65rem}
.connection-view .primary{background:#c2f3e2;color:#102d25}
.connection-view .access{border-top:1px solid var(--line);margin-top:1.6rem;padding-top:.65rem}
.connection-view .access summary{color:var(--muted);font-weight:500}
.connection-view .access[open] summary{color:var(--mint);margin-bottom:.4rem}
@media(max-width:35rem){.connection-view .buttons{gap:.3rem 1rem}.connection-view .buttons button{width:100%}}
`

// No client scripts or tracking. All user and provider strings cross an HTML
// boundary explicitly. Credentials, raw image bytes and Page grants stay server-side.
export function facebookHtml(view: FBScreen,studio=false,allowCards=!view.review&&!view.brandRoute): string {
  const { tab, review, page, post } = view
  const path = review ? "/api/meta/review" : "/api/meta/trial"
  const canAct = view.path === path && Boolean(view.csrf) && !(review && view.brandRoute)
  const brandParam = !review && view.brandRoute ? "brand=" + encodeURIComponent(view.brandRoute) : ""
  const appendBrand = brandParam ? "&amp;" + brandParam : ""
  const actionPath = path + (brandParam ? "?" + brandParam : "")
  const formats = !review && view.canPublish
  const t = (ka: string, en: string) => review ? en : ka
  const url = (tab: FBScreen["tab"], id?: string) => path + "?tab=" + tab + (id ? "&amp;id=" + encodeURIComponent(id) : "") + appendBrand
  const link = (to: FBScreen["tab"], label: string, cls = "", id?: string) =>
    `<a class="${cls}" href="${url(to, id)}">${label}</a>`
  const submit = (action: string, label: string, fields = "", cls = "primary") => canAct
    ? `<form method="post" action="${actionPath}">${hidden("csrf", view.csrf)}${fields}<button class="${cls}" name="action" value="${action}">${label}</button></form>`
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
    scheduled: t("დაგეგმილია", "Scheduled"),
    published: t("გამოქვეყნებულია", "Published"),
  }
  const account = (p: FacebookPage) => `<div class="account"><div><small>${t("Facebook-ის გვერდი", "Facebook Page")}</small>
    <bdi>${esc(p.name)}</bdi> <small>ID ${esc(p.id)}</small></div>
    <div><small>${t("ბიზნესპორტფელი", "Business portfolio")}</small><bdi>${esc(p.businessName)}</bdi></div></div>`
  // The portfolio owns the Page. It is not a second account to connect.
  const pageIdentity = (p: FacebookPage) => `<div class="account page-identity">
    <svg aria-hidden="true" viewBox="0 0 40 40" width="40">
      <circle cx="20" cy="20" r="20" fill="#1877f2"/>
      <path fill="white" d="M23 39.8V24h5l1-6h-6v-3.3c0-2 1-3.2 3.5-3.2H29V6.3C27.8 6.1 26.3 6 24.8 6 19.5 6 16 9.1 16 14.7V18h-5v6h5v15.6a20 20 0 0 0 7 .2Z"/>
    </svg>
    <div><small>Facebook-ის გვერდი</small><h2><bdi>${esc(p.name)}</bdi></h2>
      <p>გვერდის მფლობელია „<bdi>${esc(p.businessName)}</bdi>“.</p>
      <details><summary>გვერდის დეტალები</summary>
        <div>ბიზნესპორტფელი · <span dir="auto">${esc(p.businessName)}</span></div>
        <div>გვერდის ID · <span dir="ltr">${esc(p.id)}</span></div>
      </details>
    </div></div>`
  const image = (p: FBPost, thumb = false) => p.photo
    ? `<img src="${path}?photo=${encodeURIComponent(p.id)}${appendBrand}" alt="${p.story ? "ფოტო Story" : t("პოსტზე დართული ფოტო", "Photo attached to this post")}"${thumb ? ' class="thumb"' : ""}>` : ""
  const cardImage = (card: FBCard, number: number, thumb = false) =>
    `<img src="${path}?card=${encodeURIComponent(card.image)}${appendBrand}" alt="ბარათი ${number} · ${esc(card.title)}"${thumb ? ' class="thumb"' : ""}>`
  const cards = (p: FBPost) => !review && p.cards?.length ?
    `<div class="cards">${p.cards.map((card, i) =>
      `<figure>${cardImage(card,i+1)}<figcaption><small>${i+1} / ${p.cards!.length}</small><bdi>${esc(card.title)}</bdi>
        <small dir="ltr">${esc(card.link)}</small></figcaption></figure>`).join("")}</div>` : ""
  const content = (p: FBPost) => `<div class="preview">${account(p.page)}<p dir="auto">${esc(p.message)}</p>${image(p)}${cards(p)}</div>`
  const scheduleWarning = `<p class="warn">გვერდის გათიშვა დაგეგმილ გამოქვეყნებას არ აუქმებს. დროის შესაცვლელად ან გამოქვეყნების გასაუქმებლად გამოიყენე Meta Business Suite.</p>`
  const privacy = t("კონფიდენციალურობა", "Privacy")
  const saveNote = review
    ? "Use your own test business and Page. This workspace is isolated from customer accounts."
    : "Facebook-ზე მონიშნე ამ ბრენდის გვერდი და მისი ბიზნესპორტფელი." +
      " თუ სხვა ბრენდებსაც მართავ, მათთვის საჭირო გვერდები, ანგარიშები და ბიზნესპორტფელები მონიშნული დატოვე."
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

  function gallery() {
    if (!formats || !view.visuals?.length) return ""
    return `<details open><summary>შენი ვიზუალები · ${view.visuals.length}</summary>
      <p class="note">დაიმახსოვრე სასურველი ვიზუალის ნომერი და აირჩიე ქვემოთ, სიაში.</p>
      <div class="gallery">${view.visuals.map((v,i) => `<figure>
      <img loading="lazy" src="/cabinet/brand?visual=asset&amp;id=${encodeURIComponent(v.id)}${appendBrand}" alt="${esc(v.label)}">
      <figcaption><strong>№${i+1}</strong> · ${esc(v.ratio)}</figcaption></figure>`).join("")}</div></details>`
  }

  function mediaFields(number = "") {
    const options = formats && view.visuals?.length ? `<label for="asset${number}">შენახული ვიზუალი</label>
      <select id="asset${number}" name="asset${number}"><option value="">არ არის არჩეული</option>
      ${view.visuals.map((v,i) => `<option value="${esc(v.id)}">№${i+1} · ${esc(v.ratio)} · ${esc(v.label)}</option>`).join("")}</select>` : ""
    return `${options}<label for="photo${number}">${options ? "ან ატვირთე ფოტო" : t("ფოტო", "Photo")}
      ${number ? "" : `<span class="note">${t("(სურვილისამებრ)", "(optional)")}</span>`}</label>
      <input type="file" id="photo${number}" name="photo${number}" accept="image/jpeg,image/png,image/webp" aria-describedby="types">`
  }

  function cardFields(previous?: FBPost) {
    return `<h2>კარუსელის ბარათები</h2>
      <p class="note">შეავსე ზედიზედ 2–5 ბარათი. თითოეულს სჭირდება სათაური, ბმული unda.pro-ზე და ერთი ფოტო.
      ფოტოებს ცენტრიდან კვადრატულად მოვჭრით. შედეგს დადასტურებამდე ნახავ.</p>
      <p id="types" class="note">JPG, PNG ან WebP · თითო ფაილი მაქსიმუმ 4 მბ, ჯამში მაქსიმუმ 12 მბ.</p>
      <div class="fields">${Array.from({length:5},(_,i) => {
        const n = i + 1, card = previous?.cards?.[i]
        const required = n <= 2 || card ? " required" : ""
        const fields = `<fieldset><legend>ბარათი ${n}</legend>
          <label for="title${n}">სათაური</label>
          <input id="title${n}" type="text" name="title${n}" dir="auto" value="${esc(card?.title ?? "")}" maxlength="70"${required}>
          <label for="link${n}">ბმული</label>
          <input id="link${n}" type="url" name="link${n}" maxlength="2048" placeholder="https://unda.pro/"
            value="${esc(card?.link ?? (n <= 2 ? "https://unda.pro/" : ""))}"${required}>
          ${card ? cardImage(card,n,true) + '<p class="note">თუ ახალ ფოტოს არ აირჩევ, ეს ფოტო დარჩება.</p>' : ""}
          ${mediaFields(String(n))}</fieldset>`
        return required ? fields : `<details><summary>+ ბარათი ${n}</summary>${fields}</details>`
      }).join("")}</div>`
  }

  function scheduleField(previous?: FBPost) {
    if (!formats) return ""
    const local = (date: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone:"Asia/Tbilisi", year:"numeric",
      month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23" }).format(date).replace(" ", "T")
    const when = view.when ?? (previous?.scheduledAt ? local(new Date(previous.scheduledAt)) : "")
    const now = Date.now()
    return `<div class="schedule">
      <label for="schedule">გამოქვეყნების დრო <span class="note">· თბილისი (UTC+4)</span></label>
      <input type="datetime-local" name="schedule" id="schedule" value="${esc(when)}" aria-describedby="timing"
        min="${local(new Date(Math.ceil(now/60000)*60000 + 600000))}" max="${local(new Date(now + 30*86400000))}">
      <p id="timing" class="note">თუ ველს ცარიელს დატოვებ, პოსტი დადასტურებისთანავე გამოქვეყნდება.
      შეგიძლია დაგეგმო 10 წუთიდან 30 დღემდე შუალედში. გირჩევ, დასადასტურებლად მინიმუმ 15 წუთი დაიტოვო.</p></div>`
  }

  function storyFields(previous?: FBPost) {
    const visuals = view.visuals ?? []
    return `${hidden("format","story")}
      <p>აირჩიე ერთი ფოტო. მას მთლიანად შევინარჩუნებთ და საჭიროების შემთხვევაში ცარიელ სივრცეს ბუნდოვანი ფონით შევავსებთ.</p>
      <p class="note">ვერტიკალური ფორმატი · 9:16 · 1080 × 1920 პიქსელი</p>
      ${previous ? `<div class="story-history">${image(previous,true)}
        <label class="keep"><input type="checkbox" name="keepPhoto" value="1" checked>
        დატოვე ეს ფოტო, თუ ახალს არ ავირჩევ</label></div>` : ""}
      ${visuals.length ? `<fieldset><legend>შენი ვიზუალები</legend>
        <div class="story-choice">${visuals.map((v,i) => `<label>
          <img loading="lazy" src="/cabinet/brand?visual=asset&amp;id=${encodeURIComponent(v.id)}${appendBrand}" alt="${esc(v.label)}">
          <span><input type="radio" name="asset" value="${esc(v.id)}">№${i+1} · ${esc(v.ratio)}</span>
        </label>`).join("")}</div>
        <label class="keep"><input type="radio" name="asset" value="" checked>არ ავირჩიო ბიბლიოთეკიდან</label>
      </fieldset>` : ""}
      <div class="story-upload">
        <label for="photo">${visuals.length ? "ან ატვირთე ფოტო" : "ატვირთე ფოტო"}</label>
        <input type="file" name="photo" id="photo" accept="image/jpeg,image/png,image/webp" aria-describedby="types"${!visuals.length && !previous ? " required" : ""}>
        <p class="note" id="types">JPG, PNG ან WebP · მაქსიმუმ 4 მბ და 20 მეგაპიქსელი.</p>
      </div>`
  }

  function composer(previous?: FBPost) {
    if (!page || !canAct) return expired
    if (!formats && (previous?.cards || previous?.scheduledAt || previous?.story)) return expired
    if (!allowCards && previous?.cards) return expired
    const carousel = formats && allowCards && (previous ? Boolean(previous.cards) : view.carousel)
    const story = formats && (previous ? Boolean(previous.story) : view.story)
    if (story && (carousel || previous?.scheduledAt)) return expired
    const body = view.seed ?? previous?.message ?? ""
    return `${account(page)}
      ${formats && !previous ? `<div class="formats" role="group" aria-label="პოსტის ფორმატი">
      <a href="${url("posts")}"${carousel || story ? "" : ' aria-current="page"'}>ტექსტი ან ფოტო</a>
      ${!allowCards ? "" : `<a href="${url("posts")}&amp;format=carousel"${carousel ? ' aria-current="page"' : ""}>კარუსელი</a>`}
      <a href="${url("posts")}&amp;format=story"${story ? ' aria-current="page"' : ""}>ფოტო Story</a></div>` : ""}
      <form method="post" enctype="multipart/form-data" action="${actionPath}">
      ${hidden("csrf", view.csrf)}${previous ? hidden("sourceId", previous.id) : ""}
      ${story ? storyFields(previous) : `
      ${carousel ? hidden("format","carousel") : ""}
      <label for="message">${t("პოსტის ტექსტი", "Post text")}</label>
      <textarea id="message" rows="7" name="message" required dir="auto" aria-describedby="limit">
${esc(body)}</textarea>
      <p id="limit" class="note">${t("მაქსიმუმ 5 000 სიმბოლო.", "Up to 5,000 characters.")}</p>
      ${gallery()}
      ${!carousel && previous?.photo ? image(previous, true) + `<label class="keep"><input type="checkbox" name="keepPhoto" value="1" checked>
      ${t("დატოვე დართული ფოტო, თუ ახალს არ აირჩევ", "Keep the attached photo unless you choose a replacement")}</label>` : ""}
      ${carousel ? cardFields(previous) : mediaFields() + `<p id="types" class="note">${t("JPG, PNG ან WebP, მაქსიმუმ 4 მბ.", "JPG, PNG or WebP, up to 4 MB.")}</p>`}
      ${scheduleField(previous)}`}
      ${view.canPublish ? "" : cannotPublish}
      <div class="buttons"><button type="submit" class="primary" name="action" value="draft">${story ? "Story-ს გადახედვა" : t("პოსტის გადახედვა", "Preview post")}</button>
      <span class="note">${t("ამით მონახაზს შეინახავ. ჯერ არაფერი გამოქვეყნდება.", "This saves a draft. Nothing will be published yet.")}</span></div>
      </form>`
  }

  function preview(p: FBPost) {
    if (p.status !== "draft") return record(p, true)
    if (!connected(p) || (review && (p.cards || p.scheduledAt || p.story)) || (!allowCards && p.cards)) return expired
    if (p.story) {
      if (!p.photo || p.scheduledAt || p.cards || p.message) return expired
      const confirmation = `<label class="keep"><input type="checkbox" name="confirmStory" value="1" required>
        ვადასტურებ ამ ფოტოს საჯაროდ გამოქვეყნებას Story-ში.</label>`
      return `<div class="story-stage"><figure class="story-frame">${image(p)}
        <figcaption>9:16 · 1080 × 1920 პიქსელი</figcaption></figure>
        <div>${account(p.page)}
        <p>დადასტურებისთანავე ფოტო ამ გვერდის Story-ში საჯაროდ გამოჩნდება 24 საათით.</p>
        <p class="note">ფიდში პოსტი არ დაემატება. რეკლამა არ ჩაირთვება.</p>
        ${view.error ? "" : !view.canPublish ? cannotPublish :
          submit("publish", "გამოაქვეყნე Story ახლა", hidden("id",p.id) + hidden("pageId",p.page.id) + confirmation)}
        ${revise(p)}</div></div>`
    }
    const scheduled = p.scheduledAt !== undefined
    const time = scheduled ? datetime(p.scheduledAt!) : ""
    if (scheduled && !time) return expired
    const confirm = scheduled ? "ვადასტურებ, დაგეგმე გამოქვეყნება" : t("ვადასტურებ, გამოაქვეყნე საჯაროდ", "Publish publicly now")
    const notice = scheduled ? `<div class="schedule"><strong>დაგეგმილი დრო · თბილისი</strong>${time}
      <p>დადასტურების შემდეგ Facebook ამ დროს საჯაროდ გამოაქვეყნებს პოსტს გვერდზე <bdi>${esc(p.page.name)}</bdi>.</p>
      ${scheduleWarning}</div>` :
      `<p>${t("დადასტურებისთანავე ეს პოსტი საჯაროდ გამოქვეყნდება არჩეულ Facebook-გვერდზე", "Confirming will immediately publish this exact post publicly on the Facebook Page")} <bdi>${esc(p.page.name)}</bdi>.</p>`
    const ready = view.canPublish && !view.error
    return `${content(p)}${ready ? notice : view.error ? "" : cannotPublish}
      <div class="buttons">${revise(p)}
      ${ready ? submit("publish", confirm, hidden("id", p.id) + hidden("pageId", p.page.id)) : ""}</div>`
  }

  function metrics(p: FBPost) {
    const result = p.result
    if (p.story && !result)
      return '<p class="note">Story-ს მონაცემები ამჟამად მიუწვდომელია. სტატისტიკა შეგიძლია Meta Business Suite-შიც შეამოწმო.</p>'
    if (!result) return `<p class="note">${t("მონაცემები ჯერ არ მიგვიღია.", "No results have been retrieved yet.")}</p>`
    if (p.story && result.views === null && result.reach === null) {
      const ids = /^([1-9]\d{0,31})_([1-9]\d{0,31})$/.exec(p.postId ?? "")
      if (!review && connected(p) && ids && ids[1] === p.page.id) {
        const report = storyReport(p.page.id, result.permalink)
        return `<p class="note">Facebook ამ Story-ის ნახვების რაოდენობას UNDA-ს არ აწვდის.</p>
          <a href="${esc(report)}" target="_blank" rel="noreferrer noopener">სტატისტიკა Meta Business Suite-ში <span aria-hidden="true">↗</span></a>`
      }
      return '<p class="note">ამ Story-ის სტატისტიკა მიუწვდომელია.</p>'
    }
    const counts = [
      [t("ნახვები", "Views"), result.views], [t("უნიკალური მაყურებლები", "Unique viewers"), result.reach],
      [t("რეაქციები", "Reactions"), result.reactions], [t("კომენტარები", "Comments"), result.comments],
      [t("გაზიარებები", "Shares"), result.shares],
    ] as const
    const values = p.story ? counts.slice(0,2) : counts
    const number = new Intl.NumberFormat(review ? "en-GB" : "ka-GE")
    const cells = values.map(([name, count]) =>
      `<div><dt>${name}</dt><dd>${count == null ? "—" : number.format(count)}</dd></div>`).join("")
    return `<dl${p.story ? ' class="story-metrics"' : ""}>${cells}</dl>${values.some(([,n]) => n == null) ? `<p class="note">${t("ტირე ნიშნავს, რომ Facebook-მა ეს მაჩვენებელი არ მოგვაწოდა.", "A dash means Facebook did not provide this metric.")}</p>` : ""}
      ${p.measuredAt ? `<p class="note">${t("ბოლო განახლება", "Last updated")} · ${datetime(p.measuredAt)}</p>` : ""}`
  }

  function storySummary(p: FBPost) {
    const end = storyEnd(p)
    const availability = !end ? "" : end.getTime() <= Date.now()
      ? '<p class="note">Story-ს გამოქვეყნებიდან 24 საათი გავიდა.</p>'
      : `<p class="note">Story-ს ვადა იწურება · ${datetime(end.toISOString())}</p>`
    return `<div class="story-history">${image(p,true)}<div>
      <strong>ფოტო Story</strong> <span class="note">· 9:16</span>${availability}</div></div>`
  }

  function record(p: FBPost, full = false) {
    if (review && (p.cards || p.story || p.scheduledAt || p.status === "scheduled")) return ""
    const published = p.status === "published"
    const scheduled = p.status === "scheduled"
    const draft = p.status === "draft"
    const pending = p.status === "sending" || p.status === "unknown"
    const href = permalink(p)
    const label = published || scheduled ? "good" : draft ? "note" : pending ? "warn" : "bad"
    const chars = Array.from(p.message)
    const summary = chars.length > 190 ? chars.slice(0,187).join("") + "…" : p.message
    const summaryHtml = `<p class="excerpt" dir="auto">${esc(summary)}</p>`
    return `<article>
      <div class="row"><div><bdi>${esc(p.page.name)}</bdi> · <span class="${label}">${status[p.status]}</span></div>
      <small>${p.story && published && p.publishedAt ? "გამოქვეყნება · " + datetime(p.publishedAt) : t("შექმნა", "Created") + " · " + datetime(p.createdAt)}</small></div>
      ${p.story ? storySummary(p) : full ? content(p) : summaryHtml}
      ${!full && p.cards?.length ? `<p class="note">კარუსელი · ${p.cards.length} ბარათი</p>` : ""}
      ${!published && p.scheduledAt ? `<div class="schedule">გამოქვეყნების დრო · თბილისი${datetime(p.scheduledAt)}</div>` : ""}
      ${scheduled ? scheduleWarning : ""}
      ${pending && p.story ? '<p class="warn">Story შესაძლოა უკვე გამოქვეყნდა. გადაამოწმე გვერდი Facebook-ზე. ამ მოთხოვნას აღარ გავიმეორებთ.</p>' :
        pending && p.scheduledAt ? '<p class="warn">შეამოწმე დაგეგმილი პოსტები Meta Business Suite-ში. ამ მოთხოვნას აღარ გავიმეორებთ.</p>' :
        pending ? `<p class="warn">${t("პოსტი შესაძლოა უკვე გამოქვეყნდა. გადაამოწმე გვერდი Facebook-ზე. ამ მოთხოვნას აღარ გავიმეორებთ.",
        "The post may already be live. Check your Page on Facebook. UNDA will not send this request again.")}</p>` : ""}
      ${published && full ? metrics(p) : ""}
      <div class="buttons">
      ${draft && connected(p) ? link("preview", t("გადახედვა", "Review draft"), "secondary", p.id) : ""}
      ${published && href ? `<a href="${esc(href)}" target="_blank" rel="noreferrer noopener">${p.story ? "Story-ს ნახვა Facebook-ზე" : t("Facebook-ზე ნახვა", "View on Facebook")} <span aria-hidden="true">↗</span></a>` : ""}
      ${(published || scheduled) && !full ? link("results", tabs.results) : ""}
      ${scheduled && full && connected(p) && p.postId ? submit("refresh", "სტატუსის შემოწმება", hidden("id", p.id), "secondary") : ""}
      ${scheduled && !connected(p) ? link("connections", "კავშირის შემოწმება", "secondary") : ""}
      ${published && full && connected(p) && p.postId ? submit("refresh", p.story ? "Story-ის სტატუსის შემოწმება" : t("შედეგების განახლება", "Refresh results"), hidden("id", p.id), "secondary") : ""}
      </div></article>`
  }

  function render(): [string,string] {
    switch(tab) {
      case "connections":
        if (!page) return [t("Facebook-ის გვერდის დაკავშირება", "Connect your Facebook Page"), connect()]
        if (!review) return ["გვერდი დაკავშირებულია",
          `${pageIdentity(page)}
          ${view.canPublish ? "<p>პოსტს ამ გვერდზე მხოლოდ შენი დადასტურებით გამოვაქვეყნებთ.</p>" : cannotPublish}
          <div class="buttons">${goPosts}${link("results", tabs.results)}
          ${view.brandRoute&&view.brandName?`<a href="/api/meta/trial?panel=channels${appendBrand}#instagram">Instagram-ის კავშირი →</a>`:""}</div>
          <details class="access"${view.error || view.notice ? " open" : ""}><summary>ნებართვები და კავშირის მართვა</summary>
            ${details}<div class="buttons">${submit("start", "კავშირის განახლება", "", "secondary")}
            ${link("disconnect", "გვერდის გათიშვა", "danger")}</div></details>`]
        return ["Facebook Page connected",
          `${account(page)}<p>Prepare a post, then review its text, photo and destination before publishing.</p>
          ${view.canPublish ? "" : cannotPublish}
          <div class="buttons">${goPosts}${link("results", tabs.results)}</div>
          <section>${details}<div class="buttons">${submit("start", "Renew access", "", "secondary")}
          ${link("disconnect", "Disconnect Page", "danger")}</div></section>`]
      case "login": {
        const login = authorizationLink(view.loginUrl)
        if (!login) return [t("Facebook-ზე გადასვლა ვერ მოხერხდა", "Facebook login unavailable"), link("connections", tabs.connections, "secondary")]
        return [t("Facebook-ზე შესვლა", "Choose your business and Page"),
          `<p>${saveNote}</p><p>${t("გადაამოწმე ნებართვები Facebook-ზე. დაბრუნებისას UNDA-ში დაადასტურებ, რომელ გვერდს აკავშირებ.",
            "Choose a current business and a Page it owns. Check the requested permissions and return to UNDA.")}</p>
          ${details}<div class="buttons"><a class="primary" href="${login}" rel="noreferrer noopener">${t("Facebook-ზე გადასვლა", "Continue to Facebook")} <span aria-hidden="true">↗</span></a>
          ${link("connections", t("უკან", "Back"))}</div>`]
      }
      case "select": {
        const { key, pages } = view
        if (!key || !pages?.length) return [t("გვერდი ვერ ვიპოვეთ", "No eligible Page found"), expired]
        const single = pages.length === 1
        const renewal = !review && single && !!page && page.id === pages[0]!.id && page.businessId === pages[0]!.businessId
        const label = renewal ? (studio ? "კავშირის განახლება და კვლევაზე დაბრუნება" : "კავშირის განახლება")
          : studio ? "გვერდის დაკავშირება და კვლევაზე დაბრუნება" : t("ამ გვერდის დაკავშირება", "Connect this Page")
        const choose = (p: FacebookPage, suffix = "") => submit("select", label + suffix,
          hidden("key",key) + hidden("pageId",p.id) + (view.pageProof ? hidden("pageProof",view.pageProof(p)) : ""))
        if (single && !review) {
          const only = pages[0]!
          return [renewal ? "განვაახლოთ კავშირი?" : "დავაკავშიროთ ეს გვერდი?", `${pageIdentity(only)}
            <p>${renewal ? "კავშირის განახლებისას" : "დაკავშირებისას"} არაფერი გამოქვეყნდება.</p>
            <p class="note">UNDA გვერდზე წვდომის მონაცემებს დაშიფრულად შეინახავს.</p>
            <div class="buttons">${choose(only)}
              ${submit("cancel", studio ? "დაკავშირების გაუქმება და კვლევაზე დაბრუნება" : "გაუქმება", hidden("key",key),"")}</div>`]
        }
        let choices: string
        if (review) {
          choices = pages.map(p => `<section>${account(p)}${choose(p)}</section>`).join("")
        } else {
          // Only order the already eligible Pages. A name is never proof of identity.
          const normalize = (name: string) => name.trim().normalize("NFC").toLowerCase()
          const brandName = normalize(view.brandName ?? "")
          const matches = pages.filter(p => brandName && normalize(p.name) === brandName)
          const ranked = matches.length === 1 ? [...matches, ...pages.filter(p => p !== matches[0])] : pages
          const portfolios = new Map<string, FacebookPage[]>()
          for (const p of ranked) {
            const group = portfolios.get(p.businessId)
            if (group) group.push(p)
            else portfolios.set(p.businessId, [p])
          }
          choices = Array.from(portfolios.values(), group => `<section>
            <small>ბიზნესპორტფელი</small><h2><bdi>${esc(group[0]!.businessName)}</bdi></h2>
            ${group.map(p => `<div class="row page-choice">
              <div><bdi>${esc(p.name)}</bdi><small>ID ${esc(p.id)}</small></div>
              ${choose(p, `<span> · ${esc(p.name)} · ID ${esc(p.id)}</span>`)}
            </div>`).join("")}</section>`).join("")
        }
        return [t("რომელი გვერდი დავაკავშიროთ?", "Which Page do you want to connect?"),
          `<p>${t("დაკავშირებისას UNDA შეინახავს გვერდზე წვდომის მონაცემებს დაშიფრულად. არაფერი გამოქვეყნდება.",
            "UNDA will store encrypted Page credentials when you connect. Nothing will be published.")}</p>
          ${choices}${submit("cancel",studio?"დაკავშირების გაუქმება და კვლევაზე დაბრუნება":t("გაუქმება","Cancel"),hidden("key",key),"")}`]
      }
      case "disconnect":
        if (!page) return [tabs.connections,expired]
        return [t("გავთიშოთ გვერდი?", "Disconnect this Page?"),
          `${account(page)}<p>${t("UNDA ამ გვერდთან კავშირს გაწყვეტს. გამოქვეყნებული პოსტები Facebook-ზე დარჩება. Meta-ში მინიჭებული ნებართვები არ გაუქმდება.",
            "This removes the direct connection in UNDA. Published posts will remain on Facebook. To revoke permissions, remove UNDA in Facebook’s Business integrations.")}</p>
          ${review ? "" : `<p class="warn">თუ ამ გვერდით Instagram-იც დააკავშირე, ისიც გაითიშება. ამ გვერდის სარეკლამო ანგარიშიც გაითიშება UNDA-დან. Meta-ში რეკლამები არ შეჩერდება. ამ ბრენდის Facebook-სა და Instagram-ზე UNDA-ში დაგეგმილი ვიდეოები, რომლებიც ჯერ არ გაგვიგზავნია, ხელახლა უნდა დაგეგმო.</p>
          <p>Facebook-ზე უკვე დაგეგმილი პოსტები განრიგში დარჩება. მათ შესაცვლელად ან გასაუქმებლად გამოიყენე Meta Business Suite.</p>`}
          <div class="buttons">${link("connections",t("გაუქმება","Cancel"),"secondary")}
          ${submit("disconnect",t("დიახ, გათიშე", "Confirm disconnect"),hidden("pageId",page.id),"remove")}</div>`]
      case "posts":
        return [page ? formats && view.story ? "ახალი ფოტო Story" : t("ახალი პოსტი", "New post") : tabs.posts,
          `${page ? composer() : connect()}${view.posts.length ? `<section><h2>${t("ბოლო პოსტები და მონახაზები", "Recent posts and drafts")}</h2></section>
            ${view.posts.map(p => record(p)).join("")}` : ""}`]
      case "edit":
        return [formats && post?.story ? "Story-ს ფოტოს შეცვლა" : t("მონახაზის რედაქტირება", "Edit draft"),post?.status === "draft" && connected(post) ? composer(post) : expired]
      case "preview":
        return [post?.status === "draft" ? !review && post.story ? "Story-ს გადახედვა" : t("პოსტის გადახედვა", "Review your post") : tabs.posts,post ? preview(post) : expired]
      case "results": {
        const items = view.posts.filter(p => !(review && p.story) &&
          (p.status === "published" || p.status === "unknown" || p.status === "sending" || (!review && p.status === "scheduled")))
        const needsAccess = items.some(p => !p.story && connected(p) && p.status === "published" && p.result &&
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
  const identityView = !review && ((tab === "connections" && !!page) ||
    (tab === "select" && view.key && view.pages?.length === 1))
  const tag = identityView && view.brandName
    ? `<div class="tag">ბრენდი UNDA-ში · <bdi>${esc(view.brandName)}</bdi></div>`
    : `<div class="tag">Facebook${!review&&view.brandName?(tab==="select"?" · ბრენდი ":" · ")+"<bdi>"+esc(view.brandName)+"</bdi>":""}</div>`
  const check = identityView && tab === "connections" ? `<svg viewBox="0 0 24 24" aria-hidden="true"
    fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="12" r="10"/><path d="m7.5 12 3.1 3.1 6-6.2"/></svg>` : ""
  const headerAction = review
    ? '<form method="post" action="/beta/logout"><button type="submit">Sign out</button></form>'
    : studio ? '<span>ბრენდის კვლევა</span>'
    : `<a href="/cabinet?tab=connections${appendBrand}">კაბინეტში დაბრუნება</a>`
  return `<!doctype html><html lang="${review?"en":"ka"}"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="referrer" content="same-origin"><meta name="robots" content="noindex,nofollow">
    <title>${title} · UNDA Social</title><style>${css}</style></head>
    <body${studio?' class="research"':""}><header>${brand}${headerAction}</header>
    <main${identityView?' class="connection-view"':""}>${identityView?"":tag}${studio?"":`<nav aria-label="${t("Facebook-ის მართვა","Facebook workspace")}">${nav}</nav>`}
    ${identityView?tag:""}<h1>${check}${title}</h1>
    ${view.notice ? `<aside role="status" class="good">${esc(view.notice)}</aside>` : ""}
    ${view.error ? `<aside role="alert" class="bad">${esc(view.error)}</aside>` : ""}
    ${body}</main>
    <footer><a href="https://unda.pro/privacy" rel="noreferrer noopener">${privacy}</a></footer></body></html>`
}
