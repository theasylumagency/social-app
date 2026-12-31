import type { DeclaredSpec } from "./declared-spec"
import type { Measurement } from "./measurements"

/** A public listing is an observation. Neither a stock count nor a claim about demand is inferred. */
export type AssortmentLabel = {
  readonly declarations?: readonly DeclaredSpec[]
  readonly measurements?: readonly Measurement[]
  readonly name: string
  readonly category?: string
  readonly sku?: string
  readonly kind?: "category" | "product" | "service"
}
type CatalogPage = { readonly url: string; readonly assortment?: readonly AssortmentLabel[] }
type CatalogRow = Omit<AssortmentLabel, "measurements" | "declarations"> & {
  kind: NonNullable<AssortmentLabel["kind"]>
  sources: string[]
  declarations?: (DeclaredSpec & { sourceIndex: number })[]
  measurements?: (Measurement & { sourceIndex: number })[]
}
export type AssortmentMap = {
  scope: "observed"
  pagesWithListings: number
  capturedAt?: string
  rows: CatalogRow[]
}
export type AssortmentContext = {
  scope: "observed"
  categories: string[]
  groups: { category: string | null; names: string[] }[]
  observedItems: number
  omittedNames: number
  omittedCategories: number
}

function label(value: unknown, max = 240) {
  if (typeof value !== "string") return undefined
  const clean = value.normalize("NFC").replace(/\s+/gu, " ").trim()
  return clean && clean.length <= max ? clean : undefined
}
const key = (s: string) => s.normalize("NFKC").toLocaleLowerCase("ka")

/** Keep every observed listing attached to its source, independently of the model's business summary. */
export function buildAssortment(pages: readonly CatalogPage[]): AssortmentMap {
  const rows = new Map<string, CatalogRow>()
  const seen = new Set<string>()
  for (const page of pages) {
    if (!page.assortment?.length || !URL.canParse(page.url)) continue
    const url = new URL(page.url)
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) continue
    url.hash = ""
    for (const item of page.assortment) {
      const name = label(item.name)
      if (!name) continue
      const kind = item.kind ?? "product"
      const category = kind === "category" ? undefined : label(item.category)
      const sku = kind === "category" ? undefined : label(item.sku, 100)
      const identity = JSON.stringify([kind, key(name), key(category ?? ""), sku])
      const row: CatalogRow = rows.get(identity) ?? { name, kind, ...(category && { category }), ...(sku && { sku }), sources: [] as string[] }
      if (!row.sources.includes(url.href)) row.sources.push(url.href)
      if (kind === "product" && item.measurements?.length) {
        const sourceIndex = row.sources.indexOf(url.href)
        row.measurements ??= []
        for (const { property, value } of item.measurements) {
          if (!row.measurements.some(m => m.sourceIndex === sourceIndex && m.property === property && m.value === value))
            row.measurements.push({ sourceIndex, property, value })
        }
      }
      // A declaration belongs to one source, one SKU and one product card.
      // Keep different readings so the assistant can report disagreement.
      if (kind === "product" && sku && item.declarations?.length) {
        const sourceIndex = row.sources.indexOf(url.href)
        row.declarations ??= []
        for (const { property, label, value, condition } of item.declarations) {
          if (row.declarations.some(d => d.sourceIndex === sourceIndex && d.property === property &&
              d.label === label && d.value === value && d.condition === condition)) continue
          row.declarations.push({ sourceIndex, property, label, value, ...(condition ? { condition } : {}) })
        }
      }
      rows.set(identity, row)
      seen.add(url.href)
    }
  }
  return { scope: "observed", pagesWithListings: seen.size, rows: [...rows.values()] }
}

/**
 * Prefer category coverage, then distribute the text budget across groups in rounds.
 * Only the request is compacted. The complete source-backed map stays in the dossier.
 */
export function projectAssortment(map: AssortmentMap, textBudget = 24_000): AssortmentContext {
  const labels = new Map<string, string>()
  const groups = new Map<string | null, Set<string>>()
  for (const item of map.rows) {
    const category = item.kind === "category" ? item.name : item.category
    const categoryKey = category ? key(category) : null
    if (categoryKey && category && !labels.has(categoryKey)) labels.set(categoryKey, category)
    if (item.kind === "category") continue
    const group = groups.get(categoryKey) ?? new Set<string>()
    group.add(item.name)
    groups.set(categoryKey, group)
  }
  const visible = new Map<string, string>()
  let remaining = textBudget
  for (const [id, name] of labels) {
    // Reserve space for the grouping label as well as the standalone category index.
    const cost = name.length + 3 + (groups.has(id) ? name.length + 30 : 0)
    if (cost > remaining) continue
    visible.set(id, name)
    remaining -= cost
  }
  let observedItems = 0
  const selected: AssortmentContext["groups"] = []
  const queues: { source: SetIterator<string>; names: string[] }[] = []
  for (const [id, names] of groups) {
    observedItems += names.size
    if (id !== null && !visible.has(id)) continue
    const entry = { category: id === null ? null : visible.get(id)!, names: [] as string[] }
    selected.push(entry)
    queues.push({ source: names.values(), names: entry.names })
  }
  let included = 0
  let active = queues
  while (remaining > 0 && active.length) {
    active = active.filter(({ source, names }) => {
      const next = source.next()
      if (next.done) return false
      const cost = next.value.length + 3
      if (cost <= remaining) {
        names.push(next.value)
        remaining -= cost
        included++
      }
      return true
    })
  }
  return {
    scope: "observed", categories: [...visible.values()], groups: selected.filter(g => g.names.length),
    observedItems, omittedNames: observedItems - included, omittedCategories: labels.size - visible.size,
  }
}
