import { publicBrandPages, type DiscoveryPayload } from "../../blueprints/social/brand-discovery/model"
import { readDeclaredSpec, type DeclaredSpec } from "../../blueprints/social/brand-discovery/declared-spec"
import { isIsoDateTime } from "../../core/domain/primitives"
import { catalogPage } from "../weekly-planning/editor-images"

export { readDeclaredSpec, type DeclaredSpec }

type Row = NonNullable<DiscoveryPayload["assortment"]>["rows"][number]
type Capture = { url: string; capturedAt: string; observations: DeclaredSpec[] }
const code = (sku: string) => sku.normalize("NFC").trim()
const validCode = /^[\p{L}\d][\p{L}\d ._+/-]{0,99}$/u
const marker = /^(?:(?:product )?(?:id|sku|code)|(?:პროდუქტის )?(?:კოდი|id|sku))(?=\s|[:#]|$)/iu
const identity = /^(?:(?:product )?(?:id|sku|code)|(?:პროდუქტის )?(?:კოდი|id|sku))(?: *[:#] *| +)(.+)$/iu
const price = /^(?:\d{1,7}(?:[.,]\d{1,2})? *(?:₾|GEL|USD|EUR)|[₾$€] *\d{1,7}(?:[.,]\d{1,2})?)$/iu

// Only inside a single named card ending in an exact identifier. Never scan
// behind that identifier for a missing property or import free-form text.
function declarations(lines: string[], row: Row): DeclaredSpec[] {
  if (!lines.length || lines.length > 48) return []
  const result = new Map<string, DeclaredSpec>()
  const metadata = new Set<string>()
  for (const line of lines) {
    if (line.length > 320 || /[<>\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(line)) return []
    const spec = readDeclaredSpec(line)
    if (spec) {
      if (result.has(spec.property)) return []
      result.set(spec.property, spec)
      continue
    }
    // Unheaded siblings, repeated metadata or a second price can indicate
    // that the source lost a card boundary. Discard the ambiguous block.
    const key = line === row.category ? "category" : price.test(line) ? "price" :
      /^([\p{L} ]{2,50}): *\S/iu.exec(line)?.[1]?.trim().toLowerCase()
    if (!key || metadata.has(key)) return []
    metadata.add(key)
  }
  return [...result.values()]
}

// Full-text fallback only for captures preserving explicit Markdown card
// boundaries. A flattened or de-duplicated catalogue cannot bind values to IDs.
function captures(payload: DiscoveryPayload, requested?: string) {
  const result = new Map<Row, Capture[]>()
  const map = payload.assortment
  if (!map?.rows.length || map.rows.length > 50_000 || payload.sources.length > 64) return result
  const rows = new Map<string, Row | null>()
  for (const row of map.rows) {
    if (row.kind !== "product" || !row.sku) continue
    const sku = code(row.sku)
    if ((requested !== undefined && sku !== requested) || !validCode.test(sku)) continue
    rows.set(sku, rows.has(sku) ? null : row)
  }
  if (!rows.size) return result

  for (const source of publicBrandPages(payload)) {
    const { url, capturedAt, text } = source
    if (!url || !text || text.length > 30_000 || !isIsoDateTime(capturedAt) ||
        (map.capturedAt && map.capturedAt !== capturedAt) || catalogPage(payload.input.website, url) !== url ||
        payload.sources.some(s => s !== source && (s.url === url || s.key === source.key))) continue
    const found = new Map<string, DeclaredSpec[] | null>()
    for (const card of text.replace(/\r\n?/gu, "\n").split(/^#{1,6}[ \t]+/mu).slice(1)) {
      const [heading, ...body] = card.split("\n")
      const lines = body.map(line => line.normalize("NFC").trim().replace(/^[*•-] +/u, "")).filter(Boolean)
      const markers = lines.filter(line => marker.test(line))
      for (const entry of markers) {
        const id = identity.exec(entry)?.[1]
        if (!id) continue
        const sku = code(id)
        const row = rows.get(sku)
        if (!row || row.sources.length > 3 || !row.sources.includes(url)) continue
        if (found.has(sku) || markers.length !== 1 || heading?.normalize("NFC").trim() !== row.name) {
          found.set(sku, null)
          continue
        }
        found.set(sku, declarations(lines.slice(0, lines.indexOf(entry)), row))
      }
    }
    for (const [sku, observations] of found) {
      if (!observations?.length) continue
      const row = rows.get(sku)!
      const group = result.get(row) ?? []
      group.push({ url, capturedAt, observations })
      result.set(row, group)
    }
  }
  return result
}

export function capturedSpecifications(payload: DiscoveryPayload, sku: string): Capture[] {
  return [...captures(payload, code(sku)).values()].flat()
}

/** One bounded pass at capture. Never replace observations from actual cards. */
export function indexCapturedSpecifications(payload: DiscoveryPayload) {
  for (const [row, pages] of captures(payload)) {
    if (row.declarations?.length) continue
    row.declarations = pages.flatMap(({ url, observations }) => {
      const sourceIndex = row.sources.indexOf(url)
      return observations.map(spec => ({ sourceIndex, ...spec }))
    })
  }
}
