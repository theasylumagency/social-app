/** Read-only check of the project admin against the real database, before the site switches to it.
 *  It reads and renders every page for every account. It prints counts and model names only:
 *  no names, addresses, notes, brands or credentials. Error details go to stderr, which the
 *  release script keeps in a root-only file. */
import { Pool } from "pg"
import { createElement as h, type ReactElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { monthRange, orderToday } from "../src/application/admin-console/model"
import { listPeople, readLastDay, readLog, readMoney, readMonthCosts, readPerson, readToday } from "../src/infrastructure/postgres/admin-console-store"
import { CostsView, LogView, MoneyView, PeopleView, PersonView, TodayView } from "../src/app/admin/views"

let page = "connect"
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 4, options: "-c default_transaction_read_only=on -c statement_timeout=20000" })
const render = (view: ReactElement) => { if (renderToStaticMarkup(view).length < 40) throw Error("empty page") }
try {
  const month = monthRange(null)
  page = "today"
  const items = orderToday(await readToday(pool, month))
  render(h(TodayView, { items, facts: await readLastDay(pool), saved: false, changed: false }))
  page = "people"
  const people = await listPeople(pool, month)
  render(h(PeopleView, { people, search: "", filter: "", stats: true }))
  page = "person"
  for (const { id } of people) {
    const detail = await readPerson(pool, id, month)
    if (!detail) throw Error("missing person")
    render(h(PersonView, { detail, items: items.filter(i => i.ownerId === id), rate: null, testing: true }))
  }
  page = "money"
  render(h(MoneyView, { ...await readMoney(pool), testing: true }))
  page = "costs"
  const missing = new Map<string, number>()
  let calls = 0, usd = 0
  // This month and the five before it, newest first.
  for (let m = month, n = 0; n < 6; n++, m = monthRange(m.previous)) {
    const costs = await readMonthCosts(pool, m, monthRange(m.previous))
    render(h(CostsView, { costs, month: m, current: month.key, rate: { rate: 2.5, date: month.from.slice(0, 10) } }))
    calls += costs.summary.calls; usd += costs.summary.usd
    for (const x of costs.summary.unpriced) missing.set(x.model, (missing.get(x.model) ?? 0) + x.calls)
  }
  page = "log"
  render(h(LogView, { entries: await readLog(pool) }))
  console.log(`ADMIN_DATA people=${people.length} today=${items.length} calls=${calls} usd=${usd.toFixed(2)}`)
  for (const [model, n] of missing) console.log(`ADMIN_PRICE_MISSING ${/^[A-Za-z0-9._:-]{1,80}$/.test(model) ? model : "other"} calls=${n}`)
  console.log("ADMIN_DATA_OK")
} catch (error) {
  // A database error code or the error type. Never the message: it can quote a row.
  const code = (error as { code?: unknown }).code
  console.log("ADMIN_DATA_FAILED", page, typeof code === "string" && /^[A-Z0-9_]{1,30}$/.test(code) ? code : error instanceof Error ? error.name : "error")
  console.error(error)
  process.exitCode = 1
} finally { await pool.end() }
