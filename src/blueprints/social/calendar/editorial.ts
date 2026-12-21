import { GE, occurrences, type Occurrence, type RemembranceScope } from "./index"
import history from "./mourning.json"

/** One dated notice per verified declaration. Empty regions means nationwide. */
export type MourningDeclaration = {
  id: string
  start: string
  end: string
  regions: string[]
  title: string
  source: string
}

function civilDay(day: unknown): day is string {
  return typeof day === "string" && /^\d{4}-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day
}

export function parseMourningDeclarations(input: unknown): MourningDeclaration[] {
  if (!Array.isArray(input)) throw Error("Invalid mourning declaration list")
  const ids = new Set(GE.entries.map(e => e.id))
  return input.map((record, index) => {
    if (!record || typeof record !== "object") throw Error("Invalid mourning declaration")
    const { id, start, end, title, regions, source } = record
    if (typeof id !== "string" || !id.trim() || ids.has(id) ||
        typeof title !== "string" || !title.trim() ||
        !civilDay(start) || !civilDay(end) || start > end ||
        !Array.isArray(regions) || regions.some(r => typeof r !== "string" || !Object.hasOwn(GE.regions, r)) ||
        typeof source !== "string" || !URL.canParse(source) || new URL(source).protocol !== "https:") {
      throw Error("Invalid mourning declaration at index " + index)
    }
    ids.add(id)
    return { id, start, end, title, regions: [...new Set<string>(regions)], source }
  })
}

export type CalendarMention = {
  id: string
  intent: "mention" | "congratulate"
  brandFit: boolean
  audienceFit: boolean
}
export type CalendarPost = {
  date: string
  content: readonly string[]
  regions?: readonly string[]
  declarations?: readonly MourningDeclaration[]
  mentions?: readonly CalendarMention[]
  /** Explicitly selected occasions for this audience. A blank list conveys no community membership. */
  communityEventIds?: readonly string[]
  /** Set for a campaign discount, including one identified solely in actual media. */
  hasDiscount?: boolean
}

type Event = Pick<Occurrence, "id" | "title" | "tone" | "category" | "regions" | "source" | "remembranceScope">
type EditorialEvent = Omit<Event, "remembranceScope"> & {
  scope: RemembranceScope | "ordinary"
  commercialFit: "closed" | "careful" | "open"
  mentionPolicy: "silence" | "mention" | "congratulate"
  whenBrandAndAudienceFit: "mention" | "congratulate"
  doNot: string[]
  leadTimeDays: number | null
  customs: string[]
  affinities: string[]
}

// Local practices and campaign planning hints remain outside the creative input.
// Unknown preparation times are left unset. A hint never constitutes a deadline.
type Details = Partial<Pick<EditorialEvent, "customs" | "affinities" | "leadTimeDays">>
const details: Record<string, Details> = {
  alilo: { customs: ["ალილოს მსვლელობა"], affinities: ["საზოგადოებრივი ინიციატივები"] },
  kutaisoba: { customs: ["გვირილების ტრადიცია"], affinities: ["ქუთაისი", "ქველმოქმედება"] },
  "shukhuti-lelo": { customs: ["ლელობურთი შუხუთში"], affinities: ["გურია", "ხალხური სპორტი"] },
  lipanali: { customs: ["გარდაცვლილ ახლობელთა ხსოვნისადმი მიძღვნილი საოჯახო სუფრა"] },
  "lamproba-mirkma": { customs: ["საფლავებთან ცეცხლის დანთება და ლოცვა"] },
  "catholic-all-souls": { customs: ["გარდაცვლილთათვის ლოცვა", "საფლავების მონახულება"] },
  "school-start": { affinities: ["განათლება"], leadTimeDays: 21 },
  "new-wine": { affinities: ["მევენახეობა", "მეღვინეობა"], leadTimeDays: 14 },
}

function editorialEvent(event: Event, mentions: readonly CalendarMention[], regions: readonly string[],
  audience: ReadonlySet<string>): EditorialEvent {
  const scope = event.category === "declared_mourning" ? "public_mourning"
    : event.category === "global" ? "international" : event.remembranceScope ?? "ordinary"
  const closed = scope === "public_mourning"
  const careful = scope === "community"
    ? audience.has(event.id) || event.regions.some(r => regions.includes(r))
    : scope === "ordinary" && (event.tone === "solemn" || event.category === "faith" || event.category === "memory")
  const proposal = mentions.find(m => m.id === event.id)
  const relevant = proposal?.brandFit === true && proposal.audienceFit === true
  const eligibleForGreeting = event.tone === "celebration"
  const extra = Object.hasOwn(details, event.id) ? details[event.id] : undefined
  return {
    id: event.id, title: event.title, category: event.category, tone: event.tone,
    source: event.source, regions: event.regions, scope,
    commercialFit: closed ? "closed" : careful ? "careful" : "open",
    mentionPolicy: !relevant ? "silence" :
      proposal.intent === "congratulate" && eligibleForGreeting ? "congratulate" : "mention",
    whenBrandAndAudienceFit: eligibleForGreeting ? "congratulate" : "mention",
    doNot: closed ? ["ფასდაკლების შეთავაზება", "ხსოვნის დღის მილოცვა"] : [],
    customs: extra?.customs ?? [], leadTimeDays: extra?.leadTimeDays ?? null,
    affinities: extra?.affinities ?? [],
  }
}

function calendarDays(
  start: string, count: number, regions: readonly string[], declarations: readonly MourningDeclaration[],
  mentions: readonly CalendarMention[], communityEventIds: readonly string[],
) {
  if (!civilDay(start)) throw Error("Invalid calendar date")
  const dates = Array.from({ length: count }, (_, n) =>
    new Date(Date.parse(start) + n * 86400000).toISOString().slice(0, 10))
  const end = dates[dates.length - 1]!
  const audience = new Set([...communityEventIds, ...mentions.filter(m => m.audienceFit).map(m => m.id)])
  // A provisional month cannot hold a day. An explicit community connection can
  // apply outside the region where the practice originated.
  if (regions.some(code => !Object.hasOwn(GE.regions, code))) throw Error("Unknown region in GE")
  const overlaps = (e: { regions: readonly string[] }) =>
    !regions.length || !e.regions.length || e.regions.some(r => regions.includes(r))
  const exact = occurrences(GE, start, end)
    .filter(e => e.status !== "season" && e.status !== "check")
    .filter(e => overlaps(e) || (e.remembranceScope === "community" && audience.has(e.id)))
  const declared = parseMourningDeclarations([...history, ...declarations]).filter(overlaps)
  return dates.map(date => {
    const events = [
      ...exact.filter(e => e.start <= date && date <= e.end),
      ...declared.filter(e => e.start <= date && date <= e.end)
        .map(e => ({ ...e, tone: "mourning", category: "declared_mourning" })),
    ].map(e => editorialEvent(e, mentions, regions, audience))
    const sensitive = events.some(e => e.commercialFit === "closed")
    return { date, events, sensitive, noDiscounts: sensitive }
  })
}

export function editorialWeek(
  week: string, regions: readonly string[] = [], declarations: readonly MourningDeclaration[] = [],
  mentions: readonly CalendarMention[] = [], communityEventIds: readonly string[] = [],
) {
  return calendarDays(week, 7, regions, declarations, mentions, communityEventIds)
}

function normalise(s: string) {
  return s.normalize("NFKC").toLowerCase().replace(/[\u200b-\u200f\u2060\ufeff]/gu, "")
    .replace(/[−–—]/gu, "-").replace(/\s+/gu, " ").trim()
}

// The lexical pass is a backstop. Image-only discounts need a separate visual
// inspection. A percentage on its own may be a technical specification.
export function containsDiscount(content: readonly string[]) {
  const text = normalise(content.join(" "))
  const letters = text.replace(/[^\p{L}]/gu, "")
  return /ფასდაკლ|დაკლებულფას|ნახევარფას|გაიაფ|ფას(?:ი|ები|ებს|ს)?დავაკელ|განსაკუთრებულიფასი|სპეცფას|პრომოკოდ|სეილ(?:ი|ზე|ები)|ორიერთისფასად|ქეშბექ/u.test(letters)
    || /\b(?:discount\w*|sale|coupon|promo[ -]?code|save\s*\d+|half[ -]price|black friday)\b|скидк|распродаж|промокод/u.test(text)
    || /-\s*\d{1,3}(?:[.,]\d+)?\s*(?:%|პროცენტ)|\d+\s*%[\s-]*(?:off|ით\s*(?:იაფ|ნაკლებ|დაბალ)|დაზოგ|ფასდაკ|იანი\s*(?:აქცი|შეღავათ))|\d+\s*ლარით\s*იაფ|დაზოგე\S*\s*\d+|ძველი ფასი.{0,60}ახალი ფასი|1\s*\+\s*1\s*(?:აქცია|საჩუქ|უფასო)/u.test(text)
}

export function reviewCalendarPost(input: CalendarPost) {
  const mentions = input.mentions ?? []
  const day = calendarDays(input.date, 1, input.regions ?? [], input.declarations ?? [], mentions, input.communityEventIds ?? [])[0]!
  const reasons: string[] = []
  const blocked = day.noDiscounts && (input.hasDiscount === true || containsDiscount(input.content))
  if (blocked) reasons.push("საჯარო გლოვისა და საერთოეროვნული ხსოვნის დღეებში ფასდაკლების შეთავაზება დაუშვებელია. შეცვალეთ მასალა ან გამოქვეყნების დღე.")
  if (day.sensitive) {
    const titles = day.events.filter(e => e.commercialFit === "closed").map(e => e.title)
    reasons.push(titles.join(" · ") + ". ცალკე გადაამოწმეთ ტექსტი, ვიზუალი, ტონი და ამ დღეს გამოქვეყნების საჭიროება.")
  }
  for (const event of day.events) {
    if (event.scope === "community" && event.commercialFit === "careful")
      reasons.push(event.title + " — შეაფასეთ, შეეფერება თუ არა ამ აუდიტორიას პოსტი და მისი ტონი. გამოქვეყნების გადაწყვეტილება თქვენ გეკუთვნით.")
  }
  for (const mention of mentions) {
    const event = day.events.find(e => e.id === mention.id)
    if (!event) reasons.push("თარიღი ან მისი კავშირი ამ რეგიონთან დასადასტურებელია.")
    else if (event.mentionPolicy === "silence") reasons.push(event.title + " — ხსენებისთვის საჭიროა კავშირი ბიზნესთან და აუდიტორიასთან.")
    else if (mention.intent === "congratulate" && event.mentionPolicy !== "congratulate")
      reasons.push(event.title + " — გადაამოწმეთ, შეეფერება თუ არა მილოცვა ამ დღეს.")
  }
  const text = normalise(input.content.join(" "))
  for (const event of day.events) {
    if (event.scope === "international" || mentions.some(m => m.id === event.id)) continue
    const title = normalise(event.title).split(/ · | - /u)[0]!
    if (title.length >= 5 && text.includes(title))
      reasons.push(event.title + " — გადაამოწმეთ, რატომ ეხება ეს თარიღი ბიზნესსა და მის აუდიტორიას.")
  }
  const greetingContext = day.events.some(e => e.scope === "ordinary" || e.commercialFit !== "open")
  if (greetingContext && /გილოცავ|ვულოცავ|გილოცოთ|congratulat|поздравля/u.test(text) &&
      !day.events.some(e => e.mentionPolicy === "congratulate"))
    reasons.push("გადაამოწმეთ, ვისთვისაა განკუთვნილი მილოცვა და რატომ ეხება ის ამ ბრენდს.")
  const state: "clear" | "review" | "blocked" = blocked ? "blocked" : reasons.length ? "review" : "clear"
  return { ...day, state, reasons: [...new Set(reasons)] }
}
