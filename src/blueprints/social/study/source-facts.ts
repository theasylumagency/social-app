type Source = { url?: string | null; title: string; text: string }
type Fact = {
  url: string
  title: string
  field: "warranty" | "power" | "manufactureYear"
  excerpts: string[]
  possibleConflict: boolean
}

const patterns = {
  warranty: /(?:გარანტია|გარანტიის ვადა|warranty)\s*[:–-]?\s*(\d{1,3})\s*[-–]?\s*(წელი?|წლიანი|თვე|თვიანი|months?|years?)|(\d{1,3})\s*[-–]?\s*(წლიანი|წლის|თვიანი|თვის|months?|years?)\s*(?:გარანტია|warranty)/giu,
  power: /(\d{1,4}(?:[.,]\d{1,3})?)\s*(?:ცხენის\s*ძალა|ცხ[./]\s*ძ\.?|hp\b)/giu,
  manufactureYear: /(?:დამზადების|გამოშვების|წარმოების)\s+(?:თარიღი|წელი)\s*[:–-]?\s*((?:19|20)\d{2})/giu,
}

function multipleProducts(source: Source, text: string) {
  if (/\/(?:product-category|category|catalog|collections|shop)(?:[/?#]|$)/i.test(source.url ?? "")) return true
  // A component (e.g. the engine in a tiller) can have its own model code.
  const products = text.replace(/(?:ძრავის|engine)\s+(?:მოდელი|model)/giu, "")
  const models = products.matchAll(/(?:მოდელი|model)\s*[:#–-]\s*([\w./-]+)/giu)
  const ids = text.matchAll(/\bid\s*[:#–-]\s*([\w./-]+)/giu)
  const skus = text.matchAll(/\bsku\s*[:#–-]\s*([\w./-]+)/giu)
  return [models, ids, skus].some(matches => new Set(Array.from(matches, m => m[1]?.toLowerCase())).size > 1)
}

// Read the entire source before shortening it for the prompt. A difference is a
// lead for the author to check against the model and terms, never a verdict.
export function sourceFacts(sources: readonly Source[]): Fact[] {
  const facts: Fact[] = []
  for (const source of sources) {
    const { url, title } = source
    if (!url?.trim()) continue
    const content = source.text.split(/(?:მსგავსი|დაკავშირებული)\s+(?:პროდუქტები|პროდუქცია|საქონელი)|related products/i, 1)[0] ?? ""
    const text = [title, content].join("\n").replace(/[^\S\n]+/g, " ")
    const multiple = multipleProducts(source, text)
    for (const field of Object.keys(patterns) as Fact["field"][]) {
      const values = new Map<number, string>()
      for (const match of text.matchAll(patterns[field])) {
        const amount = Number((match[1] ?? match[3])?.replace(",", "."))
        const years = /^(წ|year)/i.test(match[2] ?? match[4] ?? "")
        const value = years ? amount * 12 : amount
        if (values.has(value)) continue
        const start = match.index
        const end = start + match[0].length
        const before = text.slice(Math.max(0, start - 50), start).split("\n").at(-1)
        const after = text.slice(end, end + 35).split("\n")[0]
        values.set(value, [before, match[0], after].join("").trim().slice(0, 160))
        if (values.size === 3) break
      }
      if (values.size) {
        facts.push({
          url, title: title.slice(0, 140), field,
          excerpts: [...values.values()],
          possibleConflict: !multiple && values.size > 1,
        })
      }
    }
  }
  return facts.sort((a, b) => Number(b.possibleConflict) - Number(a.possibleConflict)).slice(0, 9)
}
