// Run against a disposable copy of the current static release. The app
// renders the same disclosure from policies.mjs and serves the same JS.
import { createHash } from "node:crypto"
import { lstatSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { pages } from "./policies.mjs"

const paths = ["index.html", "social/index.html", "privacy/index.html", "terms/index.html", "refunds/index.html"]
const asset = "unda-analytics.js"
const version = js => createHash("sha256").update(js).digest("hex").slice(0,12)
const tag = js => '<script defer src="/unda-analytics.js?v=' + version(js) + '"></script>'

function once(input, anchor, replacement = anchor) {
  if (input.split(anchor).length !== 2) throw Error("Missing or ambiguous markup: " + anchor.slice(0,60))
  return input.replace(anchor, () => replacement)
}

export function addDisclosure(html) {
  // Preserve the current release's contents, including the separate OAuth
  // disclosure at part-9, and do not renumber any published deep links.
  const [title, ...body] = pages.privacy.sections[10]
  const link = '<a href="#part-11">' + title + '</a>'
  const section = '<section id="part-11"><h2>' + title + '</h2>' +
    body.map(line => '<p>' + line + '</p>').join("") + "</section>"
  for (const i of [9,10]) {
    once(html, 'href="#part-' + i + '"')
    once(html, '<section id="part-' + i + '">')
  }
  if (html.includes('part-11')) {
    once(html, 'href="#part-11"')
    once(html, 'id="part-11"')
    once(html, link)
    once(html, section)
  } else {
    html = once(html,'</div></aside>',link + '</div></aside>')
    html = once(html,'<p class="policy-date">',section + '\n<p class="policy-date">')
  }
  const date = html.includes(pages.privacy.updated) ? pages.privacy.updated : "განახლებულია 2026 წლის 20 დეკემბერს."
  return once(html,'<br>' + date + '</p>', '<br>' + pages.privacy.updated + '</p>')
}

export function stageAnalytics(root, js = readFileSync(new URL("../../public/unda-analytics.js", import.meta.url),"utf8")) {
  if (!js.trim()) throw Error("Empty analytics script")
  const file = name => join(root, name)
  const stat = name => lstatSync(file(name), {throwIfNoEntry:false})
  for (const name of [".","social","terms","privacy","refunds"])
    if (!stat(name)?.isDirectory()) throw Error("Unexpected directory: " + name)
  function checked(name) {
    if (stat(name+".br") || stat(name+".gz")) throw Error("Precompressed file: " + name)
    const entry = stat(name)
    if (!entry && name === asset) return null
    if (!entry?.isFile() || entry.nlink !== 1) throw Error("Expected regular staged file: " + name)
    return readFileSync(file(name),"utf8")
  }

  const prior = checked(asset)
  const changes = new Map()
  for (const path of paths) {
    const original = checked(path)
    if (/googletagmanager\.com|google-analytics\.com|clarity\.ms\/tag|fbevents\.js/i.test(original))
      throw Error("Existing third-party tracking markup: " + path)
    let html = original
    if (prior !== null) {
      once(html, asset)
      html = once(html, tag(prior), tag(js))
    } else {
      if (html.includes(asset)) throw Error("Unexpected existing analytics tag: " + path)
      html = once(html, "</head>", tag(js) + "\n</head>")
    }
    if (path === "privacy/index.html") html = addDisclosure(html)
    if (html !== original) changes.set(path, html)
  }
  if (prior !== js) changes.set(asset,js)
  for (const [path, content] of changes) writeFileSync(file(path),content)
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 3 || !process.argv[2]) throw Error("Expected the staged public directory")
  stageAnalytics(process.argv[2])
  console.log("UNDA_PUBLIC_ANALYTICS_OK")
}
