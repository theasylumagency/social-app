/** A labelled, supplier-declared property. Keep qualifiers attached to the value:
 * capacity, volume per charge and flow per minute answer different questions. */
export type DeclaredSpec = {
  property: "capacity" | "outputPerCharge" | "runtime" | "flowRate" | "battery" | "pressure" |
    "dimensions" | "weight" | "power" | "workingWidth" | "workingDepth" | "overallWidth" | "model"
  label: string
  value: string
  condition?: string
}

const number = String.raw`\d{1,6}(?:[.,]\d{1,3})?`
const range = `${number}(?: *[-–—] *${number})?`
const volume = `${range} *(?:ლ|ლიტრი|მლ|l|ml|lit(?:er|re)s?)`
const length = `${range} *(?:მმ|სმ|მ|mm|cm|m)`
const charge = "(?:ერთ(?:ი|ჯერადი)? (?:სრულ )?დატენვაზე|ერთი (?:სრული )?დატენვით|სრული დატენვის შემდეგ|per (?:full )?charge|on (?:a |one )?(?:full )?charge)"
const nozzle = "(?:თავაკის (?:ტიპიდან გამომდინარე|ტიპის მიხედვით|მიხედვით)|depending on (?:the )?nozzle(?: type)?)"

// Only the following closed vocabularies enter the regexes. Never retain an
// arbitrary label, sentence or trailing website instruction as a condition.
function rule(property: DeclaredSpec["property"], labels: string, quantity: string, condition = "") {
  return { property, pattern: new RegExp(`^(${labels})(?: *: *| +[–—-] +| +)(${quantity})${condition}$`, "iu") }
}
const rules = [
  rule("capacity", "(?:ავზის )?(?:მოცულობა|ტევადობა)|(?:tank )?capacity|tank volume", volume),
  rule("outputPerCharge", "თხევადი ხარჯვის მოცულობა|სითხის ხარჯი|გასაფრქვევი მოცულობა|spray volume|output|volume",
    volume, ` (${charge})`),
  rule("outputPerCharge", "(?:spray volume|output|volume) per charge|ერთი დატენვით გასაფრქვევი მოცულობა", volume),
  rule("runtime", "(?:(?:ერთი |ერთხელ )?(?:სრული )?დატენვით |აკუმულატორის |ბატარეის )?(?:მუშაობის (?:დრო|ხანგრძლივობა)(?: სრული დატენვით)?|მუშაობს)|run ?time|operating time|battery (?:life|duration)",
    `${range} *(?:საათი|საათს|საათამდე|საათის განმავლობაში|სთ|hours?|hrs?|წუთი|წთ|minutes?|mins?)`, `(?: (${charge}))?`),
  rule("flowRate", "დინების მაჩვენებლები|დინების მაჩვენებელი|სითხის ხარჯი|ნაკადის სიჩქარე|flow rate",
    `${volume} */ *(?:წთ|წუთი|min|minute)`, `(?: (${nozzle}))?`),
  rule("battery", "ბატარეა|აკუმულატორი|battery", `${number} *(?:ვ|v) */ *${number} *(?:ა[·.]?სთ|ah)`),
  rule("pressure", "(?:სამუშაო )?წნევა|(?:working )?pressure", `${range} *(?:ბარი|მპა|კპა|bar|mpa|kpa|psi)`),
  rule("dimensions", "ზომა|ზომები|გაბარიტები|dimensions|size", `(?:${number} *[x×*] *){1,2}${number} *(?:მმ|სმ|მ|mm|cm|m)`),
  rule("weight", "წონა|weight", `${number} *(?:გ|კგ|g|kg)`),
  rule("power", "სიმძლავრე|power", `${number} *(?:ვტ|კვტ|w|kw|hp|ცხ[.]?ძ)`),
  // Keep an explicit model separate from a shop's SKU. Never capture arbitrary prose.
  rule("model", "მოდელი|მოდელის კოდი|model(?: code)?", String.raw`(?=[a-z0-9-]*[a-z])(?=[a-z0-9-]*\d)[a-z0-9][a-z0-9-]{1,30}[a-z0-9]`),
  rule("workingWidth", "(?:დამუშავების|სამუშაო) სიგანე|working width", length),
  rule("overallWidth", "(?:სრული გარე|გარე|გაბარიტული|სრული) სიგანე|(?:overall|external|outside) width",
    length, "(?: (ბორბლებით|საბურავებით|ფრეზებით|with (?:wheels|tyres|tires|tines)))?"),
  rule("workingDepth", "(?:დამუშავების|სამუშაო) სიღრმე|working depth", length),
]

export function readDeclaredSpec(line: string): DeclaredSpec | undefined {
  if (line.length > 180 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(line)) return
  const clean = line.normalize("NFC").trim().replace(/^[*•-] +/u, "").replace(/\s+/gu, " ").replace(/\.$/u, "")
  for (const { property, pattern } of rules) {
    const match = pattern.exec(clean)
    if (match) return { property, label: match[1]!, value: match[2]!, ...(match[3] && { condition: match[3] }) }
  }
}
