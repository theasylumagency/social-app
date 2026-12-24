export type TrialView =
  | { step: "intro" }
  | { step: "login"; url: string }
  | { step: "confirm"; name: string; trial: string }
  | { step: "success"; name: string }
  | { step: "error"; reason: "expired" | "cancelled" | "missing" | "unavailable" | "limited" | "permissions" | "empty" }

const escapeHtml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;")

// The server constructs the authorization URL. No arbitrary redirects or credentials in links.
function facebookLogin(input: string) {
  const url = URL.parse(input)
  if (!url || url.origin !== "https://www.facebook.com" || url.username || url.password || url.hash ||
      !/^\/v\d+\.0\/dialog\/oauth$/.test(url.pathname)) return null
  for (const key of url.searchParams.keys()) {
    if (!["client_id", "config_id", "redirect_uri", "response_type", "state"].includes(key)
        || url.searchParams.getAll(key).length !== 1) return null
  }
  return escapeHtml(url.href)
}

const errors = {
  expired: ["შემოწმების დრო ამოიწურა", "თავიდან დაიწყე და შემოწმება იმავე ბრაუზერში დაასრულე."],
  cancelled: ["შემოწმება შეწყდა", "არსებული კავშირები უცვლელია. თუ Meta-ში თანხმობა უკვე გაეცი, მისი გაუქმება იქვე შეგიძლია."],
  missing: ["UNDA-ს გვერდზე წვდომა ვერ დადასტურდა", "გადაამოწმე, რომ Facebook-ზე მხოლოდ ბიზნესპორტფელი „The asylum Agency“ და გვერდი „UNDA“ მონიშნე. შემდეგ თავიდან სცადე."],
  permissions: ["საჭირო ნებართვები არასრულია", "საჭიროა სამივე უფლება — გვერდების სიის ნახვა, გვერდის მონაცემების წაკითხვა და ბიზნესის მართვა. თუ თანახმა ხარ, გადაამოწმე ნებართვები Facebook-ზე და თავიდან სცადე."],
  empty: ["Meta-მ გვერდების ცარიელი სია დააბრუნა", "გადაამოწმე, გაძლევს თუ არა შენი როლი „The asylum Agency“-ის ბიზნესპორტფელში „UNDA“-ს გვერდზე წვდომას. შემდეგ თავიდან სცადე იმავე პროფილით."],
  unavailable: ["გვერდი ვერ შევამოწმეთ", "Meta-დან პასუხი ვერ დავადასტურეთ. მოგვიანებით სცადე."],
  limited: ["ცდების ლიმიტი ამოიწურა", "ცოტა ხანს მოიცადე და შემოწმება თავიდან დაიწყე."],
} as const
const back = '<a href="/cabinet?tab=connections">კავშირებზე დაბრუნება</a>'
const retry = '<a class="primary" href="/api/meta/trial">თავიდან დაწყება</a>'
const form = '<form method="post" action="/api/meta/trial">'
const page = (name: string) => `<div class="page"><span>Facebook გვერდი</span><bdi>${escapeHtml(name)}</bdi></div>`
const consent = '<p class="note">UNDA-ში დროებითი წვდომა მაქსიმუმ 5 წუთს გაგრძელდება. Meta-ში გაცემული თანხმობა ძალაში რჩება. მისი გაუქმება იქვე შეგიძლია.</p>'

function content(view: TrialView): { title: string; body: string } {
  switch (view.step) {
    case "intro":
      return {
        title: "ვიპოვოთ UNDA-ს გვერდი Facebook-ზე",
        body: `<p>დროებითი წვდომით შევამოწმებთ, ჩანს თუ არა UNDA-ს გვერდი Meta-სგან მიღებულ სიაში.</p>
          <p>ბიზნესის მართვის ნებართვა (<code>business_management</code>) ცვლილებებსაც უშვებს. ამ ტესტში UNDA მხოლოდ მონაცემებს წაიკითხავს.</p>
          <p class="note">არაფერი გამოქვეყნდება. მუდმივი კავშირი არ შეიქმნება.</p>
          ${consent}
          ${form}<button class="primary" name="action" value="start">შემოწმების დაწყება</button>${back}</form>`,
      }
    case "login": {
      const url = facebookLogin(view.url)
      if (!url) return content({ step: "error", reason: "unavailable" })
      return {
        title: "აირჩიე ბიზნესი და გვერდი",
        body: `<p>Facebook-ზე მონიშნე მხოლოდ ეს ბიზნესპორტფელი და გვერდი.</p>
          <div class="page"><span>ბიზნესპორტფელი</span><bdi>The asylum Agency</bdi></div>
          ${page("UNDA")}
          <p>ბიზნესის მართვის უფლება ცვლილებებსაც უშვებს. ამ ტესტში UNDA მხოლოდ მონაცემებს წაიკითხავს.</p>
          ${consent}
          <div class="actions"><a class="primary" href="${url}" rel="noreferrer">Facebook-ზე გადასვლა <span aria-hidden="true">↗</span></a>${back}</div>`,
      }
    }
    case "confirm":
      return {
        title: "ეს შენი ბრენდის გვერდია?",
        body: `${page(view.name)}<p>ეს გვერდი Meta-ს სიაში ვიპოვეთ. დადასტურების შემდეგ მხოლოდ ამ გვერდზე წვდომას შევამოწმებთ. არაფერი გამოქვეყნდება.</p>
          <p class="note">თუ შემოწმებას გააუქმებ, Meta-ში გაცემული თანხმობა ძალაში დარჩება.</p>
          ${form}<input type="hidden" name="trial" value="${escapeHtml(view.trial)}">
            <button class="primary" name="action" value="confirm">დიახ, შეამოწმე</button>
            <button name="action" value="cancel">გაუქმება</button></form>`,
      }
    case "success":
      return {
        title: "პირდაპირი წვდომა დადასტურდა",
        body: `${page(view.name)}<p>UNDA-მ გვერდი Meta-სგან მიღებულ სიაში იპოვა, წინასწარ ცნობილი ID-ით ძიების გარეშე. გვერდის მონაცემები პირდაპირ Meta-დან წავიკითხეთ.</p>
          <p>არსებული კავშირები უცვლელია. მუდმივი კავშირი არ შექმნილა და არაფერი გამოქვეყნებულა.</p>
          <p class="note">დროებითი წვდომა დასრულდა. Meta-ში გაცემული თანხმობა ძალაში რჩება. მისი გაუქმება იქვე შეგიძლია.</p>
          <div class="actions">${back}</div>`,
      }
    case "error": {
      const [title, message] = errors[view.reason]
      return { title, body: `<p>${message}</p><div class="actions">${view.reason === "cancelled" ? "" : retry}${back}</div>` }
    }
  }
}

// Standalone route response. Do not load tracking scripts, fonts or application layout assets.
export function trialHtml(view: TrialView): string {
  const { title, body } = content(view)
  // A no-referrer form submission can send Origin: null. Preserve the local POST origin only.
  const referrer = view.step === "intro" || view.step === "confirm" ? "same-origin" : "no-referrer"
  return `<!doctype html>
<html lang="ka"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="${referrer}"><meta name="robots" content="noindex,nofollow">
<title>${title} · UNDA</title>
<style>
*{box-sizing:border-box}
html{color-scheme:dark;background:#111922;color:#edf3fa;font:100%/1.75 system-ui,sans-serif}
body{margin:0;display:grid;place-items:center;min-height:100vh;min-height:100svh;padding:clamp(1rem,5vw,3rem)}
main{width:min(100%,36rem);min-width:0;overflow-wrap:anywhere}
header{display:flex;align-items:center;gap:.6rem;font-weight:750;font-size:1.2rem;margin-bottom:1.4rem}
svg{background:#edf3fa;color:#111922;border-radius:.5rem}
section{background:#1a2531;border:1px solid #364554;border-radius:1.2rem;padding:clamp(1.1rem,5vw,2.4rem)}
small{color:#6ed9be;font-size:.875rem;font-weight:560}
h1{margin:.55rem 0 1rem;font-size:clamp(1.35rem,4vw,1.8rem);line-height:1.42;letter-spacing:-.02em;text-wrap:balance}
p{margin:0 0 .75rem}.note,.page span{color:#b7c8d7;font-size:.9rem}
.page{display:grid;margin:1.2rem 0;padding:.85rem 1rem;background:#233240;border-radius:.75rem}
bdi{font-size:1.2rem;font-weight:650}
form,.actions{display:flex;align-items:center;flex-wrap:wrap;gap:.5rem 1.25rem;margin-top:1.65rem}
a,button{display:inline-flex;justify-content:center;align-items:center;gap:.55rem;min-height:2.9rem;border:none;border-radius:.65rem;
background:transparent;color:#bcd7f4;padding:.6rem 0;font:600 .925rem/1.6 system-ui,sans-serif;cursor:pointer;text-decoration:none}
.primary{background:#d7e8fb;color:#101c29;padding-inline:1.2rem}
.primary:hover{background:#b9d7f9}
:is(a,button):not(.primary):hover{text-decoration:underline;text-underline-offset:.28em}
:focus-visible{outline:3px solid #6ed9be;outline-offset:4px}
@media(max-width:32rem){a,button{width:100%}}
</style></head>
<body><main>
<header><svg aria-hidden="true" width="32" height="32" viewBox="0 0 64 64">
<path d="M7 24Q18 8 32 19T57 14M7 37Q18 21 32 32T57 27M7 50Q18 34 32 45T57 40" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round"/></svg>UNDA</header>
<section aria-labelledby="heading"><small>Facebook · წვდომის შემოწმება</small>
<h1 id="heading">${title}</h1>${body}</section></main></body></html>`
}
