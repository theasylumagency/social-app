import georgia from "./ge.json"

export type RemembranceScope = "public_mourning" | "community" | "international"

export type Occasion = {
  id: string
  title: string
  when: string
  category: string
  regions: string[]
  place?: string
  context: string
  tone: string
  remembranceScope?: RemembranceScope
  source: string
  sourceTitle: string
  annualDates?: Record<string, string>
  yearWindows?: Record<string, string>
}

type Status = "fixed" | "calculated" | "annual" | "season" | "check"
export type Occurrence = Occasion & { start: string; end: string; status: Status }
export type CountryCalendar = {
  country: string
  timeZone: string
  regions: Record<string,string>
  edition: string
  entries: Occasion[]
  movable: (rule: string, year: number) => string | undefined
}

// Work with local civil dates only. Avoid conversion through the host time zone.
function civil(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString().slice(0,10) !== value) throw Error("Invalid calendar date: " + value)
  return value
}
function shift(value: string, delta: number) {
  return new Date(Date.parse(civil(value)) + delta * 86400000).toISOString().slice(0,10)
}
export function localDay(now: Date, pack: CountryCalendar) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: pack.timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now)
}

function geMovable(rule: string, year: number) {
  const easter = /^easter([+-]\d+)$/.exec(rule)
  if (easter) {
    // Julian paschalion. Convert the ecclesiastical date before applying offsets.
    const d = (19 * (year % 19) + 15) % 30
    const e = (2 * (year % 4) + 4 * (year % 7) - d + 34) % 7
    const gap = Math.floor(year / 100) - Math.floor(year / 400) - 2
    return shift(year + "-03-22", d + e + gap + Number(easter[1]))
  }
  // The Saturday strictly preceding 8 November. The local church may
  // vary the service, so the editorial policy treats the day cautiously.
  if (rule === "dimitri-saturday") {
    const date = year + "-11-08"
    return shift(date, -1 - new Date(date).getUTCDay())
  }
  if (rule === "retail+1") {
    const nov = year + "-11-01"
    const thursday = (4 - new Date(nov).getUTCDay() + 7) % 7
    return shift(nov, thursday + 22)
  }
}

// The cultural tone alone cannot determine which audiences observe a memorial.
function readOccasion({ remembranceScope, ...entry }: Omit<Occasion, "remembranceScope"> & { remembranceScope?: string }): Occasion {
  const memorial = entry.tone === "remembrance" || entry.tone === "mourning"
  if (!memorial && remembranceScope === undefined) return entry
  if (!memorial || (remembranceScope !== "public_mourning" && remembranceScope !== "community" && remembranceScope !== "international")
    || (entry.category === "global") !== (remembranceScope === "international"))
    throw Error("Invalid or missing calendar remembrance scope: " + entry.id)
  return { ...entry, remembranceScope }
}

export const GE: CountryCalendar = {
  country: "GE", timeZone: "Asia/Tbilisi", edition: "2026-12-21.3", entries: georgia.map(readOccasion), movable: geMovable,
  regions: {
    AB: "აფხაზეთი", AJ: "აჭარა", TB: "თბილისი", GU: "გურია", IM: "იმერეთი", KA: "კახეთი",
    MM: "მცხეთა-მთიანეთი", RL: "რაჭა-ლეჩხუმი და ქვემო სვანეთი", SZ: "სამეგრელო-ზემო სვანეთი",
    SJ: "სამცხე-ჯავახეთი", KK: "ქვემო ქართლი", SK: "შიდა ქართლი",
  },
}

function resolve(entry: Occasion, year: number, pack: CountryCalendar): Occurrence | null {
  const day = (date: string, status: Status): Occurrence =>
    ({ ...entry, start: civil(date), end: date, status })
  const rule = entry.when
  const override = entry.annualDates?.[year]
  if (override) return day(year + "-" + override, "annual")
  if (/^\d{4}-/.test(rule)) return rule.startsWith(year + "-") ? day(rule, "annual") : null
  if (/^\d\d-\d\d$/.test(rule)) {
    if (rule === "02-29" && new Date(Date.UTC(year, 1, 29)).getUTCMonth() !== 1) return null
    return day(year + "-" + rule, "fixed")
  }
  const calculated = pack.movable(rule, year)
  if (calculated) return day(calculated, "calculated")
  // A lunar schedule is never carried forward to an unresearched year.
  const window = entry.yearWindows ? entry.yearWindows[year] : rule.split(":")[1]
  if (entry.yearWindows && !window) return null
  if (!/^(months|check):/.test(rule) || !window || !/^\d\d-\d\d$/.test(window)) throw Error("Unknown calendar rule: " + rule)
  const first = Number(window.slice(0,2)), last = Number(window.slice(3))
  if (first < 1 || first > 12 || last < 1 || last > 12) throw Error("Invalid calendar window")
  const start = year + "-" + window.slice(0,2) + "-01"
  const end = new Date(Date.UTC(year + (last < first ? 1 : 0), last, 0)).toISOString().slice(0,10)
  return { ...entry, start, end, status: rule.startsWith("months:") ? "season" : "check" }
}

/** Region queries include country-wide dates and never collapse coincident events. */
export function occurrences(pack: CountryCalendar, from: string, to: string, regions: readonly string[] = []) {
  if (civil(from) > civil(to)) throw Error("Reversed calendar window")
  if (regions.some(code => !Object.hasOwn(pack.regions, code))) throw Error("Unknown region in " + pack.country)
  const results: Occurrence[] = []
  for (const entry of pack.entries) {
    if (regions.length && entry.regions.length && !entry.regions.some(code => regions.includes(code))) continue
    for (let year = Number(from.slice(0,4)) - 1; year <= Number(to.slice(0,4)); year++) {
      const event = resolve(entry, year, pack)
      if (event && event.end >= from && event.start <= to) results.push(event)
    }
  }
  return results.sort((a,b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id))
}

export function culturalContext(week: string, pack: CountryCalendar = GE, regions: readonly string[] = []) {
  const from = shift(week, -7), to = shift(week, 34)
  const events = occurrences(pack, from, to, regions).map(event => ({
    title: event.title, category: event.category,
    ...(event.status === "season" || event.status === "check"
      ? { months: [event.start.slice(0,7), event.end.slice(0,7)] }
      : { date: event.start }),
    timing: event.status === "check" ? "needsConfirmation" : event.status,
    area: [...event.regions.map(code => pack.regions[code]), event.place].filter(Boolean).join(" · ") || pack.country,
    context: event.context, tone: event.tone,
  }))
  return { country: pack.country, edition: pack.edition, timeZone: pack.timeZone, week, from, to, events }
}
