import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { pages } from "./policies.mjs"

// Read either the webplan or the pre-production Google review release and emit a new file. Never edit the live site in place.
const originalSection = "543e000d5d07b561ce0fca0aeafa85aad073246fc9d80a2b4feec3b8c3638983"
const priorDate = "განახლებულია 2026 წლის 15 დეკემბერს."
const reviewSection = "34db0ca1938623a57e7729bcda318293528bea859726ddd46c7e5b5a270f8b28"
const reviewDate = "განახლებულია 2026 წლის 17 დეკემბერს."
const digest = text => createHash("sha256").update(text).digest("hex")
export function notice(privacy) {
  const [title, ...body] = privacy.sections[8]
  return '<section id="part-9"><h2>' + title + '</h2>' +
    body.map(p => '<p>' + p + '</p>').join('') + '</section>'
}

export function revisePrivacy(html) {
  const parts = html.split('<section id="part-9">')
  const end = parts[1]?.indexOf('</section>') ?? -1
  if (parts.length !== 2 || end < 0 ||
      !parts[1].includes('<section id="part-10">') || !parts[0].includes('href="#part-9"'))
    throw Error("Missing or ambiguous privacy markup")
  const old = '<section id="part-9">' + parts[1].slice(0, end + '</section>'.length)
  const hash = digest(old)
  const date = hash === originalSection ? priorDate : hash === reviewSection ? reviewDate : null
  if (!date) throw Error("Unexpected existing GA4 disclosure")
  if (html.split(date).length !== 2 || html.includes(date === reviewDate ? priorDate : reviewDate))
    throw Error("Unexpected or ambiguous privacy date")
  const suffix = parts[1].slice(end + '</section>'.length)
  if (!suffix.includes('<p class="policy-date">') || !suffix.includes('<br>' + date + '</p>'))
    throw Error("Check policy date")
  return parts[0] + notice(pages.privacy) + suffix.replace(date, pages.privacy.updated)
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [, , input, output] = process.argv
  if (!input || !output || process.argv.length !== 4) throw Error("Expected input and new output HTML paths")
  const result = revisePrivacy(readFileSync(input,"utf8"))
  writeFileSync(output,result,{flag:"wx"})
  console.log("UNDA_GOOGLE_NOTICE_STAGED",digest(result))
}
