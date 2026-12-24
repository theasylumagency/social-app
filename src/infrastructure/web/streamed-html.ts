import { loadBuffer, type CheerioAPI } from "cheerio"

// React (Next.js, Remix and others) can send a page in parts. The first screen is a
// placeholder and the real content follows in hidden blocks, which a small inline
// script moves into place. A reader that skips hidden elements sees an empty page.
const moves = /\$R([CRS])\("([^"\\]{1,80})","([^"\\]{1,80})"/gu
const MAX_MOVES = 300

type Node = ReturnType<ReturnType<CheerioAPI>["contents"]>[number]

/** The page after those moves. No script runs: only the pairs of ids are read. */
export function assembleStreamedHtml(html: Buffer): Buffer {
  if (!html.includes('id="S:') && !html.includes(":S:")) return html
  const $ = loadBuffer(html, { encoding: { defaultEncoding: "utf-8" } })
  const code = $("script:not([src])").toArray().map(script => $(script).text()).filter(text => text.includes("$R")).join("\n")
  let moved = 0
  for (const [, kind, first, second] of code.matchAll(moves)) {
    if (moved >= MAX_MOVES) break
    const [target, source] = kind === "S" ? [second!, first!] : [first!, second!]
    const template = $("template").filter((_i, node) => $(node).attr("id") === target).first()
    const block = $("[id]").filter((_i, node) => $(node).attr("id") === source).first()
    if (!template.length || !block.length) continue
    if (kind !== "S") {
      // The placeholder reaches the closing mark of its own boundary.
      let depth = 0, node = template[0]!.nextSibling as Node | null
      while (node) {
        const next = node.nextSibling as Node | null
        if (node.type === "comment") {
          const mark = node.data
          if (mark === "/$") { if (!depth) break; depth-- } else if (/^\$[?!~]?$/u.test(mark)) depth++
        }
        $(node).remove()
        node = next
      }
    }
    template.before(block.contents())
    template.remove()
    block.remove()
    moved++
  }
  return moved ? Buffer.from($.html()) : html
}
