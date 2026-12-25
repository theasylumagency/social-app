// Adds the team section to a disposable copy of the public Social page,
// between the sample week and the free research. Safe to run again: an
// earlier copy of the section and its assets is replaced as a whole.
// With --remove the section and its assets are taken out instead.
import { createHash } from "node:crypto"
import { existsSync, lstatSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const digest = text => createHash("sha256").update(text).digest("hex").slice(0,12)
const styles = readFileSync(new URL("team.css", import.meta.url),"utf8")
const client = readFileSync(new URL("team.js", import.meta.url),"utf8")
const page = "social/index.html"
const anchor = '<section class="try-free" id="research"'
const assets = '<link rel="stylesheet" href="/assets/team.css?v=' + digest(styles) + '">\n' +
  '<script defer src="/assets/team.js?v=' + digest(client) + '"></script>\n'

// The four AI roles correspond to separate steps of the weekly worker:
// audience research, creative exploration, writing and independent review.
const roles = [
  ["research", "მკვლევარი", "ადგენს, ვის ველაპარაკებით და რა აწუხებს."],
  ["idea", "კრეატიული მენეჯერი", "ეძებს იდეას, რომელზეც თვალი შეჩერდება."],
  ["author", "ავტორი", "იდეას ტექსტად აქცევს, თქვენი ბრენდის ხმით."],
  ["editor", "რედაქტორი", "აჩერებს იმას, რაც არ დასტურდება."],
  ["owner", "თქვენ", "კითხულობთ, ცვლით ან ამტკიცებთ. უთქვენოდ არაფერი ქვეყნდება."],
]

// These are toggle buttons. main.js treats every role="tab" on the page as a
// day of the sample week, so that role must not appear here.
const buttons = roles.map(([id, name, about]) =>
  `<button type="button" aria-pressed="false" data-role="${id}"><strong>${name}</strong><span>${about}</span></button>`
).join("\n      ")

export const section = `<section class="team" id="team" aria-labelledby="team-title">
 <div class="shell">
  <div class="overline"><svg viewBox="0 0 54 42" width="50" height="40" aria-hidden="true" fill="none"><path d="M2 15C8 15 13 3 21 3s10 10 17 10S49 4 53 4M2 26c6 0 11-12 19-12s10 10 17 10 11-9 15-9M2 37c6 0 11-12 19-12s10 10 17 10 11-9 15-9" stroke="currentColor" stroke-width="4.2"/></svg> ვინ მუშაობს პოსტზე</div>
  <div class="section-heading"><h2 id="team-title">ოთხი აზრი, <span>ერთი ხელმოწერა</span></h2><p>ასე მომზადდა „თიხას“ ოთხშაბათის პოსტი. ოთხივე როლს AI ასრულებს. აირჩიეთ <span>ერთ-ერთი</span> და ნახეთ, რა დატოვა ფურცელზე.</p></div>
  <div class="team-work">
    <div class="team-bar">
      <div class="team-roles" role="group" aria-label="ვინ მუშაობს პოსტზე">
      ${buttons}
      </div>
      <p class="team-about" aria-live="polite"></p>
    </div>
    <div class="team-paper">
      <div class="team-start">
        <div class="team-brief">
          <p class="team-slip" data-trace="research"><b>ვის ვწერთ</b> მყიდველს, რომელსაც ორი ერთნაირი ჭიქა უნდა. მცირე სხვაობა წუნი ჰგონია.</p>
          <p class="team-kind">Instagram · პოსტის მონახაზი</p>
        </div>
        <figure class="team-sketch" data-trace="idea">
          <svg viewBox="0 0 300 196" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="ფანქრის ესკიზი: ორი ჭიქა, ერთს ოდნავ უფრო ფართო პირი აქვს">
            <path d="M43 58C44 43 126 43 127 58C126 73 44 73 43 58ZM43 59C44 98 47 138 50 168C58 181 113 181 120 168C123 138 126 98 127 59M163 56C165 39 265 39 267 56C265 73 165 73 163 56ZM163 57C168 96 176 136 180 168C188 181 243 181 250 168C254 136 262 96 267 57"/>
            <path stroke-width="1" d="M48 58C50 48 120 48 122 58C119 68 51 68 48 58M42 62C44 100 46 136 49 166M46 92C60 104 111 104 125 91M48 120C62 131 109 131 123 119M49 146C63 156 107 156 121 145M106 82L122 74M105 92L124 82M104 104L123 94M104 115L122 105M103 128L121 117M102 140L121 129M102 152L120 141M101 164L119 153M169 56C172 45 258 45 261 56C257 67 173 67 169 56M268 60C263 98 256 136 252 166M170 91C186 104 246 104 261 90M175 120C190 131 241 131 256 119M178 146C192 156 239 156 253 145M243 82L261 73M242 93L260 83M240 105L258 95M239 116L256 106M237 129L254 118M236 141L252 130M235 153L251 142M234 165L249 154M20 180C60 176 90 184 142 180M126 186L158 184M168 181C210 177 250 185 286 180M256 187L290 185"/>
            <path stroke-width="1.3" d="M44 24L126 24M50 19L44 24L50 29M120 19L126 24L120 29M164 20L266 20M170 15L164 20L170 25M260 15L266 20L260 25"/>
          </svg>
          <figcaption>სხვაობას ნუ დავმალავთ. ვაჩვენოთ.</figcaption>
        </figure>
      </div>
      <p class="team-text"><span data-trace="author">ორი ერთნაირი ჭიქა? ერთსა და იმავე ჩარხზე, იმავე თიხითაც კი, ცოტა განსხვავებული გამოდის. ჭიქის პირს თითებით ვაყალიბებ.</span> <del data-trace="editor">ყოველი მეათე ღუმელში ტყდება.</del> <span class="team-remark" data-trace="editor"><svg viewBox="0 0 64 26" width="60" height="25" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M58 22C38 24 18 18 6 6M5 18L5 5L18 7"/></svg> საიდან ვიცით? სახელოსნოს ეს არ უთქვამს. ამოვიღოთ.</span> <span data-trace="author">წყვილიდან ერთს სულ ოდნავ უფრო ფართო პირი აქვს. თქვენ რომელს აირჩევდით?</span></p>
      <div class="team-sign" data-trace="owner">
        <p><b>დადასტურებულია</b> „თიხას“ მფლობელი, ოთხშაბათი</p>
        <svg viewBox="0 0 230 64" width="230" height="64" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="ხელმოწერა"><path d="M8 46C20 12 38 4 36 28C34 52 16 54 24 36C36 12 56 20 53 40C52 52 66 46 72 32C76 23 83 27 80 38C78 48 92 44 99 33C108 19 112 42 126 35C146 25 150 38 164 31C184 21 200 30 224 20"/><path stroke-width="1.6" d="M60 58C100 50 150 50 196 46"/></svg>
      </div>
    </div>
  </div>
  <p class="team-note">კომენტარებს, პირად შეტყობინებებსა და რეკლამას თქვენი გუნდი მართავს. „თიხა“ გამოგონილი სახელოსნოა.</p>
 </div>
</section>
`

function once(html, from, to) {
  if (html.split(from).length !== 2) throw Error("Missing or ambiguous markup: " + from.slice(0,65))
  return html.replace(from, () => to)
}

export function removeTeam(input) {
  const html = input
    .replace(/<section class="team" id="team"[\s\S]*?<\/section>\n/, "")
    .replace(/<link rel="stylesheet" href="\/assets\/team\.css\?v=[a-f0-9]{12}">\n<script defer src="\/assets\/team\.js\?v=[a-f0-9]{12}"><\/script>\n/, "")
  if (/id="team"|\/assets\/team\./.test(html)) throw Error("Unexpected earlier team section")
  return html
}

export function addTeam(input) {
  let html = removeTeam(input)
  if (html.indexOf('id="week"') < 0 || html.indexOf('id="week"') > html.indexOf(anchor)) throw Error("Unexpected section order")
  html = once(html, anchor, section + anchor)
  return once(html, "</head>", assets + "</head>")
}

export function stageTeam(root, remove = false) {
  const file = name => join(root, name)
  function checked(name, optional = false) {
    if ([".gz",".br"].some(ext => existsSync(file(name+ext)))) throw Error("Precompressed copy of " + name)
    const stat = lstatSync(file(name), {throwIfNoEntry:false})
    if (!stat && optional) return null
    if (!stat?.isFile() || stat.nlink !== 1) throw Error("Expected regular file " + name)
    return readFileSync(file(name),"utf8")
  }
  const output = {
    [page]: remove ? removeTeam(checked(page)) : addTeam(checked(page)),
    "assets/team.css": remove ? null : styles,
    "assets/team.js": remove ? null : client
  }
  const before = Object.fromEntries(Object.keys(output).map(name => [name, checked(name, name !== page)]))
  for (const [name, value] of Object.entries(output)) {
    if (before[name] === value) continue
    if (value === null) rmSync(file(name))
    else writeFileSync(file(name),value)
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [root, option, ...rest] = process.argv.slice(2)
  if (!root || rest.length || (option !== undefined && option !== "--remove")) throw Error("Expected one staged public directory")
  stageTeam(root, option === "--remove")
  console.log("UNDA_PUBLIC_TEAM_OK")
}
