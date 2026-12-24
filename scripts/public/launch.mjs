// Apply to a disposable copy of the five-page UNDA release. All expected
// anchors and the assets are checked before writing any file to that copy.
import { createHash } from "node:crypto"
import { existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { pages } from "./policies.mjs"
import { addDisclosure } from "./analytics.mjs"

const digest = text => createHash("sha256").update(text).digest("hex")
const styles = readFileSync(new URL("launch.css", import.meta.url),"utf8")
const client = readFileSync(new URL("launch.js", import.meta.url),"utf8")
const assets = '<link rel="stylesheet" href="/assets/launch.css?v=' + digest(styles).slice(0,12) + '">\n' +
  '<script defer src="/assets/launch.js?v=' + digest(client).slice(0,12) + '"></script>\n'
const research = `<section class="try-free" id="research" aria-labelledby="launch-title"><div class="shell">
<div>
  <span>UNDA Social · ერთი ბრენდი · 0 ₾</span>
  <h2 id="launch-title">რითი დაიწყებდა შენი ბრენდი საუბარს?</h2>
  <p class="launch-copy">შევისწავლით შენს ბიზნესსა და კონკურენტებს, შევადგენთ სოციალური მედიის სტრატეგიას და დავწერთ ერთ მზა პოსტს. ნახავ, ვის უნდა ელაპარაკო და რატომ.</p>
</div>
<div class="launch-entry">
  <div id="launch-field" hidden>
    <label for="launch-site">ვებსაიტის მისამართი <span>(არასავალდებულო)</span></label>
    <input type="text" inputmode="url" enterkeyhint="go" id="launch-site" name="website" maxlength="260" spellcheck="false" autocomplete="off" autocapitalize="none" aria-describedby="launch-hint launch-error" placeholder="მაგ. unda.pro">
    <p id="launch-error" role="alert"></p>
  </div>
  <p id="launch-hint" class="launch-note">ვებსაიტი არ გაქვს? რეგისტრაციის შემდეგ შეგიძლია შენი საქმიანობა ორი-სამი წინადადებით აღწერო.</p>
  <div class="actions launch-cta">
    <a class="btn darkbtn" id="launch-go" href="https://app.unda.pro/research">მიიღე უფასო კვლევა ↗</a>
    <a class="quiet" href="https://app.unda.pro/register">რეგისტრაცია კვლევის გარეშე ↗</a>
  </div>
  <p class="launch-note">კვლევას ანგარიშში შესვლისა და ბრენდის დადასტურების შემდეგ დავიწყებთ. ბარათი არ გჭირდება.</p>
</div>
`

const prices = `<div class="section-heading"><h2>აირჩიე ტარიფი</h2><p>დაიწყე ერთი ბრენდის უფასო კვლევით ან აირჩიე ფასიანი პაკეტი იმის მიხედვით, რამდენ ბრენდს მართავ.</p></div>
 <article class="launch-plan" id="free-plan" aria-labelledby="free-title">
   <div>
     <h3 id="free-title">ერთი ბრენდის კვლევა</h3>
     <p>ბრენდის შეფასება, კონკურენტებთან შედარება, სტრატეგია და ერთი მზა პოსტი. შედეგები შენს კაბინეტში რჩება.</p>
     <p>კვლევას ერთხელ ვატარებთ. დადასტურების შემდეგ ბრენდის ან ვებსაიტის შეცვლა უფასო ტარიფით აღარ შეგიძლია.</p>
   </div>
   <div class="quote">
     <p>უფასო · 1 ბრენდი</p>
     <strong>0 ₾</strong>
     <a class="btn darkbtn" id="choose-free" href="https://app.unda.pro/research">დაიწყე უფასოდ ↗</a>
   </div>
 </article>
 <div class="calculator">
  <div class="options">
    <h3>სოციალური მედიის მართვა</h3>
    <p>ფასიან პაკეტებში შედის შემდგომი დაგეგმვა, პოსტების მომზადება, გამოქვეყნება და შედეგების ანალიზი.</p>`

// Wording of the release that offered a first-week plan. The page around it is unchanged.
const wording = [
  ["რაზე ღირს საუბარი პირველ კვირაში?", "რითი დაიწყებდა შენი ბრენდი საუბარს?"],
  ["შევისწავლით შენს ბიზნესს და შევადგენთ სოციალური მედიის სტრატეგიას. პირველი კვირის გეგმაში ნახავ, რა თემები შევარჩიეთ, ვისთვის და რატომ.",
    "შევისწავლით შენს ბიზნესსა და კონკურენტებს, შევადგენთ სოციალური მედიის სტრატეგიას და დავწერთ ერთ მზა პოსტს. ნახავ, ვის უნდა ელაპარაკო და რატომ."],
]
const socialWording = [...wording,
  ["ბრენდის პირველადი დიაგნოსტიკა, სტრატეგია და პირველი კვირის გეგმა. შედეგები შენს კაბინეტში რჩება.",
    "ბრენდის შეფასება, კონკურენტებთან შედარება, სტრატეგია და ერთი მზა პოსტი. შედეგები შენს კაბინეტში რჩება."],
  ["რეგისტრაციის შემდეგ ერთ ბრენდს უფასოდ შევისწავლით. მიიღებთ პირველად დიაგნოსტიკას, სტრატეგიასა და პირველი კვირის გეგმას. პოსტების ტექსტებსა და ვიზუალურ მასალებს ფასიანი პაკეტით მოვამზადებთ. კვლევისთვის ბარათი საჭირო არ არის.",
    "რეგისტრაციის შემდეგ ერთ ბრენდს უფასოდ შევისწავლით. მიიღებთ შეფასებას, კონკურენტებთან შედარებას, სტრატეგიასა და ერთ მზა პოსტს. კვირის გეგმას, დანარჩენ პოსტებსა და ვიზუალურ მასალებს ფასიანი პაკეტით მოვამზადებთ. კვლევისთვის ბარათი საჭირო არ არის."],
]

function once(html, from, to) {
  if (html.split(from).length !== 2) throw Error("Missing or ambiguous markup: " + from.slice(0,65))
  return html.replace(from, () => to)
}

function refreshPage(input, social) {
  const hero = social ? '<a class="btn darkbtn" href="#pricing">ტარიფები</a>' :
    '<a class="btn solid" href="/social/">გაიცანით UNDA Social</a>'
  const entry = '<a class="btn ' + (social ? 'darkbtn' : 'solid') + '" href="#research">მიიღე უფასო კვლევა</a>'
  if (input.includes('id="launch-site"')) {
    const html = (social ? socialWording : wording).reduce((page, [from, to]) => page.includes(to) ? page : once(page, from, to), input)
    for (const fragment of [entry, research, assets, ...(social ? [prices] : [])]) once(html, fragment, fragment)
    return html
  }
  const start = input.indexOf('<section class="try-free" id="research">')
  const end = input.indexOf(social ? '</div></section>' : '<aside class="website-note">', start)
  const old = input.slice(start,end)
  if (start < 0 || end < start || digest(old) !== "cc732ed9f20f3444d983f64ae9bfb86c24ef3f381d67ef3c778b21f1fcc86757")
    throw Error("Unexpected free research section")
  let html = once(input, old, research)
  html = once(html, hero, entry)
  html = once(html, "</head>", assets + "</head>")
  if (!social) return html
  html = once(html, `<div class="section-heading"><h2>რამდენ ბრენდს მართავთ?</h2><p>ყველა პაკეტში შედის ბრენდის გაცნობა, დაგეგმვა, პოსტების მომზადება, გამოქვეყნება და ანგარიში.</p></div>
 <div class="calculator">
  <div class="options">`, prices)
  html = once(html, "შეგიძლიათ დაათვალიეროთ კაბინეტი, შეინახოთ კვლევები და ნახოთ სამუშაო კვირის მაგალითი. უფასო ანგარიშისთვის ბარათი საჭირო არ არის.",
    "რეგისტრაციის შემდეგ ერთ ბრენდს უფასოდ შევისწავლით. მიიღებთ შეფასებას, კონკურენტებთან შედარებას, სტრატეგიასა და ერთ მზა პოსტს. კვირის გეგმას, დანარჩენ პოსტებსა და ვიზუალურ მასალებს ფასიანი პაკეტით მოვამზადებთ. კვლევისთვის ბარათი საჭირო არ არის.")
  if (!html.includes("ყველა ფასიან ტარიფში შედის დახმარება")) {
    html = once(html, "ყველა ტარიფში შედის დახმარება", "ყველა ფასიან ტარიფში შედის დახმარება")
    html = once(html, "ყველა ტარიფში შედის. Google-ს ჯერ არ დაუდასტურებია UNDA-ს წვდომა ანალიტიკის მონაცემებზე. დაკავშირებისას შეიძლება გაფრთხილება ნახოთ.",
      "ყველა ფასიან ტარიფში შედის. Google-მა დაადასტურა UNDA-ს მოთხოვნა ანალიტიკის მონაცემების წაკითხვაზე.")
  }
  return html
}

const prior = {
  // Each section lists the published versions it may replace.
  terms: {
    2:["982d758a41a2407d83f17896b9a3e6fcdb35fc2f493968bedfbd516f0613ae1b","a234956dda93c9c8be03c7efe118a2b376d103dd987d35f3a84d941a18563dbd"],
    // LinkedIn and Bank of Georgia were added to the cabinet copy first.
    4:["8cd5ed9c8ea8149d32991745494bf00a881e113d4f258c8af13342302d0b652c"],
    5:["2e16687d73f001406be7f16e215b25fc331c9cdcc91d95a62183049427aadc8b"],
  },
  privacy: {
    2:["8ffe60422adab2c6abbc1f84ca782b24de3c5c2cbfb4a4285f05dceb3a4f3dd2","33664a58ee65c4f5a9b6d8bfc5e67510a87830386e070a36d1f26bf52f29cd4d"],
    3:["208e10c0ca7e1c1a8353370ee97418469bf20d2ad27455a8539daa72df000711"],
    4:["bad94bbc25a9ad8b142166a0aeb39175bdd92388fa3b7bf8750813900d6413b2","adef215a4af64e424c9841be76eb7cc0ad373ae9eb4f7a07a793e52b8ee1ddb2"],
    5:["17b482075bbd529aaeeebc318365b62ee45cd6405251dfc1bc75efbb2243cc72"],
    7:["37ff76b63f6230b099c9ac2dc254a64e0ef6afc6419d6f7889ad9b7050805110","ed8276b4f67abf7842b93a8e19c1b2dbec43433d69c7418cb57864123f9b005d"],
    9:["cae751ad606762b287ec43552f2ca61e04df5d7a8d91d2ebfe00f766470bc700"],
  }
}
export function refreshPolicy(html, slug) {
  const page = pages[slug]
  for (const [id, expected] of Object.entries(prior[slug])) {
    const [title, ...lines] = page.sections[Number(id)-1]
    const start = '<section id="part-'+id+'"><h2>'+title+'</h2>'
    const next = start + lines.map(line => "<p>" + line + "</p>").join("") + "</section>"
    const index = html.indexOf(start)
    const end = html.indexOf("</section>", index)
    const block = html.slice(index, end + 10)
    if (index < 0 || end < index || html.split(start).length !== 2 || (block !== next && !expected.includes(digest(block))))
      throw Error("Unexpected section " + slug + "/" + id)
    html = once(html, block, next)
  }
  const dated = html.match(/<br>განახლებულია 2026 წლის \d{1,2} დეკემბერს\.<\/p>/g)
  if (dated?.length !== 1) throw Error("Unexpected policy date: " + slug)
  html = once(html, dated[0], "<br>" + page.updated + "</p>")
  return slug === "privacy" ? addDisclosure(html) : html
}

export function stagePublic(root) {
  const file = name => join(root, name)
  for (const dir of [".","social","privacy","terms","assets"]) {
    if (!lstatSync(file(dir)).isDirectory()) throw Error("Invalid staging directory " + dir)
  }
  function checked(name, optional = false) {
    if ([".gz",".br"].some(ext => existsSync(file(name+ext)))) throw Error("Precompressed copy of " + name)
    const stat = lstatSync(file(name), {throwIfNoEntry:false})
    if (!stat && optional) return null
    if (!stat?.isFile() || stat.nlink !== 1) throw Error("Expected regular file " + name)
    return readFileSync(file(name),"utf8")
  }
  const output = {
    "index.html":refreshPage(checked("index.html"),false),
    "social/index.html":refreshPage(checked("social/index.html"),true),
    "terms/index.html":refreshPolicy(checked("terms/index.html"),"terms"),
    "privacy/index.html":refreshPolicy(checked("privacy/index.html"),"privacy"),
    "assets/launch.css":styles,
    "assets/launch.js":client
  }
  if (!checked("assets/main.js").includes("https://app.unda.pro/sandbox/start?plan=")) throw Error("Unexpected checkout")
  for (const name of ["assets/launch.js","assets/launch.css"]) {
    const before = checked(name, true)
    if (before !== null && before !== output[name]) throw Error("Unexpected existing " + name)
  }
  for (const [name, value] of Object.entries(output)) {
    if (/Google-ს ჯერ არ დაუდასტურებია|7 დღეში ერთხელ|კიდევ ორ ბიზნესს|სატესტო სიაში/.test(value))
      throw Error("Outdated disclosure in " + name)
  }
  for (const [name, value] of Object.entries(output)) {
    if (checked(name,true) !== value) writeFileSync(file(name),value)
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 3 || !process.argv[2]) throw Error("Expected one staged public directory")
  stagePublic(process.argv[2])
  console.log("UNDA_PUBLIC_LAUNCH_OK")
}
