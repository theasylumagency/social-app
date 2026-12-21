import type { DiscoveryPayload } from "../brand-discovery/model"
import { PROPERTY_NAMES, signature, type Measurement, type MeasuredProperty } from "../brand-discovery/measurements"
import type { PostOutline } from "./posts"

/** A private planning claim. Saved schedules predating this check have no field. */
export type ProductContrast = {
  property: MeasuredProperty
  leftKey: string
  rightKey: string
  buyerRelevance: string
}
export const PRODUCT_CONTRAST_SCHEMA = {
  type: ["object", "null"], additionalProperties: false,
  required: ["property", "leftKey", "rightKey", "buyerRelevance"],
  properties: {
    property: { type: "string", enum: PROPERTY_NAMES },
    leftKey: { type: "string", maxLength: 32 }, rightKey: { type: "string", maxLength: 32 },
    buyerRelevance: { type: "string", minLength: 8, maxLength: 280 },
  },
}
export const CONTRAST_RULE = `When a concept depends on a difference between products, verify the exact property that the reader will see or use. Price, model number, image dimensions and product identity cannot establish a size, capacity, weight or power difference. Require comparable evidence and a concrete consequence for the buyer. Keep the narrative if evidence is missing: use one real product or defer the comparison until checked. Same-scale room views require verified physical dimensions, orientation, framing basis and a calibrated room reference. Never scale to fit or invent a room measurement.`
export const SCHEDULE_CONTRAST_RULE = CONTRAST_RULE + `
For each post relying on a physical contrast between named products, set contrast to the measured property, leftKey and rightKey from productMeasurements and a Georgian buyerRelevance. Use the exact item names in the private brief or visual. The two observations must measure the same property and actually differ after unit conversion. Do not reuse another pair's observations. productMeasurements are internal observations, not authority to publish specifications. If the property is missing, equal, conflicting or unsupported, remove the claimed difference and reframe around one real item, a clearly anonymous exercise (only where appropriate), or pick another post while awaiting verification. Never merely delete the keys. For posts without this comparison set contrast to null. A subjective interpretation of a work does not require a measurement.`

type Fact = Measurement & { key: string; name: string; sku?: string }
const norm = (s: string) => s.normalize("NFKC").toLocaleLowerCase("ka").replace(/\s+/gu, " ").trim()

/** Keys map to the frozen dossier's product, measurement and source URL via
 * sourceIndex. No excerpts, URLs or model-written statements cross this boundary. */
export function productMeasurements(basis: DiscoveryPayload, budget = 12000): Fact[] {
  const observed = new Map<string, Fact | null>()
  for (const [r, row] of (basis.assortment?.rows ?? []).entries()) {
    if (row.kind !== "product") continue
    for (const [i, m] of (row.measurements ?? []).entries()) {
      if (!row.sources[m.sourceIndex] || !signature(m)) continue
      const id = JSON.stringify([norm(row.name), m.property])
      const first = observed.get(id)
      if (first === undefined) observed.set(id, {
        key: "measure-" + r + "-" + i, name: row.name, ...(row.sku && { sku: row.sku }),
        property: m.property, value: m.value,
      })
      else if (first && (first.sku !== row.sku || signature(m) !== signature(first))) observed.set(id, null)
    }
  }
  const facts: Fact[] = []
  for (const item of observed.values()) if (item) {
    const size = JSON.stringify(item).length + 1
    if (size > budget) continue
    budget -= size
    facts.push(item)
  }
  return facts
}

// Catch a named execution that omits its own structured claim. This is a
// backstop for common wording, not semantic understanding of arbitrary copy.
const cues: Record<MeasuredProperty, RegExp> = {
  dimensions: /(?:^|[^\p{L}])(?:ზომ|მასშტაბ|თარგ(?!მ)|გაბარიტ|განზომილებ|სიდიდ|ფართობ)|მცირე და დიდ|პატარა და დიდ|\b(?:sizes?|scale|dimensions?|templates?|larger|smaller)\b|\d\s*[×x*]\s*\d/iu,
  weight: /(?:^|[^\p{L}])(?:წონ|სიმძიმ|მძიმე|მსუბუქ)|\b(?:weight|heavier|lighter)\b/iu,
  capacity: /ტევადობ|მოცულობ|\b(?:capacity|volume)\b/iu,
  power: /სიმძლავრ|მძლავრ|\b(?:power|wattage)\b/iu,
}
function mentions(text: string, label: string) {
  const name = norm(label)
  if (!name) return false
  let start = text.indexOf(name)
  while (start >= 0) {
    if (!/[\p{L}\p{N}]/u.test(text[start - 1] ?? "") && !/[\p{L}\p{N}]/u.test(text[start + name.length] ?? "")) return true
    start = text.indexOf(name, start + 1)
  }
  return false
}

// Only bind explicit dimensions immediately attached to a product name.
// A separate wall or camera distance is not a measurement of that product.
const pairPattern = /\d+(?:[.,]\d+)?\s*[×x*]\s*\d+(?:[.,]\d+)?\s*(?:mm|cm|m|მმ|სმ|მ|px|in)(?![\p{L}\p{N}])/giu
function mismatchedDimension(text: string, names: string[], facts: readonly Fact[]) {
  for (const match of text.matchAll(pairPattern)) {
    const prefix = text.slice(0, match.index).replace(/(?:-ის)?[\s,:.()"'”»–—-]*(?:(?:ზომა|ზომები|ზომით|dimensions|size)[\s:–—-]*)?$/iu, "")
    const adjacent = names.filter(name => prefix.endsWith(name)).sort((a, b) => b.length - a.length)[0]
    if (!adjacent) continue
    const source = facts.find(f => f.property === "dimensions" && norm(f.name) === adjacent)
    if (!source || signature(source) !== signature({ property: "dimensions", value: match[0] })) return true
  }
  return false
}

export function validateProductContrasts(posts: readonly PostOutline[], basis: DiscoveryPayload, facts = productMeasurements(basis)) {
  const names = new Set([
    ...(basis.assortment?.rows ?? []).filter(row => row.kind === "product").map(row => row.name),
    ...(basis.prices ?? []).map(row => row.name),
  ].map(norm))
  const errors: string[] = []
  posts.forEach((post, i) => {
    const c = post.contrast
    const text = norm([post.title, post.brief.job, post.brief.takeaway, ...post.brief.points, post.visual.description, ...post.visual.frames].join(" "))
    const properties = PROPERTY_NAMES.filter(property => cues[property].test(text))
    if (!c && !properties.length) return
    const matched = [...names].filter(name => mentions(text, name))
    const issue = (reason: string) => errors.push("posts[" + i + "]: " + reason + ". Use a supported pair or a single real product without the unsupported contrast.")
    if (properties.includes("dimensions") && mismatchedDimension(text, matched, facts)) {
      issue("Dimensions attached to a named work lack a matching physical measurement")
      return
    }
    if (!c) {
      if (matched.length >= 2) issue("Named physical comparison needs source-backed contrast keys")
      return
    }
    const a = facts.find(f => f.key === c.leftKey)
    const b = facts.find(f => f.key === c.rightKey)
    if (!a || !b || norm(a.name) === norm(b.name) || (a.sku && a.sku === b.sku) ||
        !matched.includes(norm(a.name)) || !matched.includes(norm(b.name)) ||
        matched.some(name => name !== norm(a.name) && name !== norm(b.name))) {
      issue("Use the two named items' own distinct measurement keys")
    } else if (a.property !== c.property || b.property !== c.property || properties.some(p => p !== c.property)) {
      issue("Verify exactly the displayed property on both products")
    } else if (!signature(a) || !signature(b) || signature(a) === signature(b)) {
      issue("No verified difference in " + c.property + " after unit conversion")
    }
  })
  return errors
}
