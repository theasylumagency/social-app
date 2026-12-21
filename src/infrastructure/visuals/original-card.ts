import { createHash } from "node:crypto"
import sharp from "sharp"

type Size = { width: number; height: number }
type Region = Size & { left: number; top: number }
type Raster = Size & { rgb: Buffer }
export type OriginalPlan = {
  // Pin to the approved source, independently of the file supplied at render time.
  sourceSHA256: string
  crop?: Region
  frame: Region
  matte: string
}
export const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex")
const fail = (message: string): never => { throw new Error(message) }
const inside = (r: Region, size: Size) =>
  [r.left, r.top, r.width, r.height].every(Number.isSafeInteger) &&
  r.left >= 0 && r.top >= 0 && r.width > 0 && r.height > 0 &&
  r.left + r.width <= size.width && r.top + r.height <= size.height

async function decode(bytes: Buffer, lossless = false): Promise<Raster> {
  const image = sharp(bytes, { failOn: "warning", limitInputPixels: 40_000_000 })
  const meta = await image.metadata()
  if ((meta.pages ?? 1) !== 1 || (meta.orientation ?? 1) !== 1 ||
      meta.space !== "srgb" || meta.depth !== "uchar" ||
      (meta.format !== "png" && (lossless || meta.format !== "jpeg"))) {
    fail("Expected a single upright sRGB 8-bit image. Final card and plate must be PNG.")
  }
  if (meta.hasAlpha && !(await image.stats()).isOpaque) fail("Transparent pixels require a reviewed opaque master")
  const { data, info } = await image.removeAlpha().raw().toBuffer({ resolveWithObject: true })
  if (info.channels !== 3) fail("RGB required")
  return { width: info.width, height: info.height, rgb: data }
}

function raw(r: Raster) {
  return sharp(r.rgb, { raw: { width: r.width, height: r.height, channels: 3 } })
}

// Canonical, non-generative reference. Decode before resizing so a decoder
// cannot silently pre-shrink or alter the crop. No cover, extend, or upscale.
async function reference(source: Buffer, p: OriginalPlan, plate: Size) {
  if (sha256(source) !== p.sourceSHA256) fail("Source SHA-256 does not match the approved original")
  if (!inside(p.frame, plate) || !/^#[0-9a-f]{6}$/i.test(p.matte)) fail("Invalid frame or matte")
  const raster = await decode(source)
  const crop = p.crop ?? { left: 0, top: 0, width: raster.width, height: raster.height }
  if (!inside(crop, raster)) fail("Invalid crop")
  const { left, top, width, height } = crop
  const { data, info } = await raw(raster).extract({ left, top, width, height })
    .resize({ width: p.frame.width, height: p.frame.height, fit: "inside", withoutEnlargement: true,
      kernel: sharp.kernel.lanczos3 }).raw().toBuffer({ resolveWithObject: true })
  const scale = Math.min(1, p.frame.width / width, p.frame.height / height)
  if (info.width > width || info.height > height || Math.abs(info.width - width * scale) > 1 ||
      Math.abs(info.height - height * scale) > 1) fail("Invalid proportional downscale")
  const art = { width: info.width, height: info.height, rgb: data }
  const region = {
    left: p.frame.left + Math.floor((p.frame.width - art.width) / 2),
    top: p.frame.top + Math.floor((p.frame.height - art.height) / 2),
    width: art.width, height: art.height,
  }
  return { region, art }
}

// Number of extra copies of the first/last row and column (not counting
// the original). Natural stripes are valid if also in the pinned reference.
function edges(r: Raster) {
  const { width: w, height: h, rgb } = r
  function row(y: number) { return rgb.subarray(y*w*3, (y+1)*w*3) }
  function sameColumn(a: number, b: number) {
    for (let y = 0; y < h; y++)
      if (rgb.readUIntBE((y*w+a)*3, 3) !== rgb.readUIntBE((y*w+b)*3, 3)) return false
    return true
  }
  let top = 0, bottom = 0, left = 0, right = 0
  while (top+1 < h && row(0).equals(row(top+1))) top++
  while (bottom+1 < h && row(h-1).equals(row(h-2-bottom))) bottom++
  while (left+1 < w && sameColumn(0, left+1)) left++
  while (right+1 < w && sameColumn(w-1, w-2-right)) right++
  return { top, bottom, left, right }
}

function offset(r: Size, x: number, y: number) { return 3*(y*r.width + x) }
function slice(r: Raster, area: Region) {
  const { width, height, top, left } = area
  const rgb = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++) {
    const i = offset(r, left, top+y)
    r.rgb.copy(rgb, y*width*3, i, i+width*3)
  }
  return { width, height, rgb }
}

// A separate pass reads the *encoded* export, reconstructs the original from
// its pin and crop, and checks all RGB bytes including gutters and exterior.
// Never take a "reference" hash from an output or from its untrusted metadata.
export async function verifyOriginalCard(source: Buffer, plate: Buffer, p: OriginalPlan, png: Buffer) {
  const base = await decode(plate, true)
  const final = await decode(png, true)
  if (base.width !== final.width || base.height !== final.height) fail("Canvas size changed")
  const { region, art } = await reference(source, p, base)
  const actual = slice(final, region)
  const repeats = edges(actual), expected = edges(art)
  for (const side of ["top","bottom","left","right"] as const)
    if (repeats[side] !== expected[side]) fail("Repeated edge mismatch: " + side)
  if (!actual.rgb.equals(art.rgb)) fail("Artwork pixels differ from approved crop and scale")
  const matte = Number.parseInt(p.matte.slice(1), 16)
  const f = p.frame
  for (let y = 0; y < base.height; y++) {
    for (let x = 0; x < base.width; x++) {
      if (x >= region.left && x < region.left+region.width && y >= region.top && y < region.top+region.height) continue
      const i = offset(base, x, y)
      const gutter = x >= f.left && x < f.left+f.width && y >= f.top && y < f.top+f.height
      if (final.rgb.readUIntBE(i, 3) !== (gutter ? matte : base.rgb.readUIntBE(i, 3)))
        fail(gutter ? "Unexpected pixel in matte" : "Unapproved pixel outside frame")
    }
  }
  return { sourceSHA256: p.sourceSHA256, plateSHA256: sha256(plate), region, repeats,
    referenceRGB: sha256(art.rgb), exportedRGB: sha256(actual.rgb), pngSHA256: sha256(png) }
}

// No export is returned until the verification pass accepts its encoded bytes.
export async function assembleOriginalCard(source: Buffer, plate: Buffer, p: OriginalPlan) {
  const base = await decode(plate, true)
  const { region, art } = await reference(source, p, base)
  const f = p.frame, matte = Buffer.from(p.matte.slice(1), "hex")
  for (let y = f.top; y < f.top+f.height; y++) {
    const i = offset(base, f.left, y)
    base.rgb.fill(matte, i, i+f.width*3)
  }
  for (let y = 0; y < art.height; y++)
    art.rgb.copy(base.rgb, offset(base, region.left, region.top+y), 3*y*art.width, 3*(y+1)*art.width)
  const png = await raw(base).png({ palette: false, compressionLevel: 8 }).toBuffer()
  const audit = await verifyOriginalCard(source, plate, p, png)
  return { png, audit }
}
