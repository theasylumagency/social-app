import { createHash } from "node:crypto"
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { company } from "./policies.mjs"

// Apply after the static site and Google disclosures have been assembled.
// Emit only five replacement HTML files into a new directory. Never edit the source.
const inputs = {
  "index.html": "c65c213b62d5e3ed6775c68cbc95b5e381f6e48790ca25709c1a34b049e68853",
  "social/index.html": "0787e608069b07989131c4f18953bac898dc2b05c3a1575da2953f8fd625aaea",
  "terms/index.html": "660a25344536584040964055eb5c393f50729d2cb4b6970eb9f9909a99806f56",
  "privacy/index.html": "e00d7d92230d928fde65a5cb6f84ad8e68143e4c5d798e48d5b254f522b66673",
  "refunds/index.html": "36ca134bc2d942311d873215468f1a7974fbf76114beabbe598e49a531700a02",
}
const lastPolicy = '<a href="/refunds">გაუქმება და თანხის დაბრუნება</a>'
const end = '</div><div class="baseline">'
const operator = '<span>' + company + ' · <a href="tel:+995590903701">+995&nbsp;590&nbsp;90&nbsp;37&nbsp;01</a></span>'

export function addContact(html) {
  const parts = html.split(lastPolicy + end)
  if (parts.length !== 2 || !parts[0].includes('<footer class="foot">') ||
      !parts[0].includes('<div class="policies">') || !parts[1].includes('</footer>') ||
      html.includes('href="tel:')) throw Error("Unexpected UNDA footer")
  return parts[0] + lastPolicy + operator + end + parts[1]
}

export function stageContact(input, output) {
  const edits = Object.entries(inputs).map(([route, hash]) => {
    const file = join(input, route)
    if (!lstatSync(file).isFile() || existsSync(file + ".gz") || existsSync(file + ".br"))
      throw Error("Expected uncompressed HTML " + route)
    const html = readFileSync(file, "utf8")
    if (createHash("sha256").update(html).digest("hex") !== hash)
      throw Error("Unexpected public source " + route)
    return [route, addContact(html)]
  })
  mkdirSync(output)
  for (const [route, html] of edits) {
    const file = join(output, route)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, html, { flag: "wx", mode: 0o644 })
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 4) throw Error("Expected source directory and new output directory")
  stageContact(process.argv[2], process.argv[3])
  console.log("UNDA_CONTACT_HTML_STAGED")
}
