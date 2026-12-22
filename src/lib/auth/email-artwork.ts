import { join } from "node:path"

// Inline PNGs work without a public image endpoint or any recipient-specific requests.
// Rasterize the existing cabinet mark and decorative wave once per server process.
type InlineImage = { cid: string; filename: string; contentType: "image/png"; content: Buffer }
let artwork: Promise<InlineImage[]> | undefined

async function createArtwork(): Promise<InlineImage[]> {
  const { default: sharp } = await import("sharp")
  const lines = Array.from({ length: 24 }, (_, i) => {
    const t = i / 23
    return `<path stroke="url(#blue)" stroke-width="0.85" stroke-opacity="${0.92 - 0.38 * t}"
      d="M0 ${55 + 25*t} C74 ${57 - 35*t} 109 ${-48 + 160*t} 191 ${37 + 18*t} S278 ${76 - 85*t} 321 ${10 + 19*t}"/>`
  })
  const wave = `<svg xmlns="http://www.w3.org/2000/svg" width="580" height="192" viewBox="0 0 290 96">
    <defs><linearGradient id="blue"><stop stop-color="#0c1624"/><stop offset=".48" stop-color="#76abf4"/><stop offset="1" stop-color="#d1e7ff"/></linearGradient></defs>
    <rect width="290" height="96" fill="#0c1624"/><g fill="none">${lines.join("")}</g>
  </svg>`
  const [mark, field] = await Promise.all([
    sharp(join(process.cwd(), "public", "account-mark.svg"), { density: 144 }).resize(80, 80).png({ palette: true }).toBuffer(),
    sharp(Buffer.from(wave)).png({ palette: true, colours: 64, dither: 0 }).toBuffer(),
  ])
  return [
    { cid: "mark@unda.pro", filename: "unda.png", contentType: "image/png", content: mark },
    { cid: "wave@unda.pro", filename: "wave.png", contentType: "image/png", content: field },
  ]
}

export async function inlineArtwork(html: string | undefined) {
  if (!html?.includes("cid:mark@unda.pro")) return []
  // A missing decorative asset must never block account access.
  return artwork ??= createArtwork().catch(() => [])
}

export async function previewHtml(html: string) {
  for (const { content, cid } of await inlineArtwork(html)) {
    html = html.replace(`cid:${cid}`, `data:image/png;base64,${content.toString("base64")}`)
  }
  return html
}
