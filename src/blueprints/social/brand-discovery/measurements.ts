/** Physical observations only. The source card supplies a value for one product.
 * No image dimensions, price, implied orientation, shipping box or stock count. */
export const PROPERTY_NAMES = ["dimensions", "weight", "capacity", "power"] as const
export type MeasuredProperty = typeof PROPERTY_NAMES[number]
export type Measurement = { property: MeasuredProperty; value: string }
const scale = {
  dimensions: { mm: 1, "მმ": 1, cm: 10, "სმ": 10, m: 1000, "მ": 1000 },
  weight: { g: 1, "გ": 1, kg: 1000, "კგ": 1000 },
  capacity: { ml: 1, "მლ": 1, l: 1000, "ლ": 1000 },
  power: { w: 1, "ვტ": 1, kw: 1000, "კვტ": 1000 },
} as const

/** Compare in common units. Rotating the same outline does not make a new size. */
export function signature(measurement: Measurement): string | null {
  const pair = measurement.property === "dimensions"
  const match = /^(\d{1,6}(?:[.,]\d{1,2})?)\s*(?:[×x*]\s*(\d{1,6}(?:[.,]\d{1,2})?)\s*)?([a-zა-ჰ]+)$/iu.exec(measurement.value)
  if (!match || pair !== !!match[2]) return null
  const factor = (scale[measurement.property] as Record<string, number> | undefined)?.[match[3]!.toLowerCase()]
  if (typeof factor !== "number") return null
  const numbers = match.slice(1, pair ? 3 : 2).map(n => Math.round(Number(n.replace(",", ".")) * 100) * factor)
  if (numbers.some(n => !(n > 0))) return null
  return measurement.property + ":" + numbers.sort((a, b) => a - b).join("×")
}

/** Accept an unambiguous dimension line or an explicitly labelled scalar, never
 * arbitrary prose. Parenthesized imperial equivalents are not separate facts. */
export function readMeasurement(line: string): Measurement | undefined {
  const clean = line.normalize("NFKC").trim().replace(/\s+/gu, " ")
  if (clean.length > 220 || /(?:frame|shipping|packag|box|ჩარჩო|შეფუთ|ყუთ|ტრანსპორტ|მიწოდ|დაახლოებით|approx)/iu.test(clean)) return
  const value = clean.replace(/\s*\(\d+(?:\.\d+)?\s*[×x]\s*\d+(?:\.\d+)?\s*(?:in|inches)\)$/iu, "")
  const scalar = /^(weight|წონა|capacity|მოცულობა|ტევადობა|power|სიმძლავრე)\s*:?\s*(.+)$/iu.exec(value)
  const item: Measurement = scalar
    ? { property: /^(?:weight|წონა)$/iu.test(scalar[1]!) ? "weight" : /^(?:power|სიმძლავრე)$/iu.test(scalar[1]!) ? "power" : "capacity", value: scalar[2]! }
    : { property: "dimensions", value: value.split("·").at(-1)!.trim().replace(/^(?:dimensions|size|ზომა|ზომები)\s*:?\s*/iu, "") }
  return signature(item) ? item : undefined
}
