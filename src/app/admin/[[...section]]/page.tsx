import { notFound } from "next/navigation"
import { ADMIN_SECTIONS, adminSectionLabels, monthRange, orderToday, type AdminSection } from "../../../application/admin-console/model"
import { readImageCosts } from "../../../infrastructure/postgres/image-costs"
import { usdToGel } from "../../../infrastructure/exchange-rate"
import { listPeople, readLastDay, readLog, readMoney, readMonthCosts, readPerson, readToday } from "../../../infrastructure/postgres/admin-console-store"
import { studyAdmin } from "../../../lib/brand/study-metrics"
import { countPendingOffers, listOffers } from "../../../lib/billing/offers"
import { requireInternalAdmin } from "../../_server/admin"
import { getDatabasePool } from "../../_server/database"
import { testingPayments } from "../../_server/sandbox"
import { AdminShell } from "../shell"
import { OffersView } from "../offers"
import { CostsView, LogView, MoneyView, PeopleView, PersonView, TodayView } from "../views"
import "../admin.css"

type Props = { params: Promise<{ section?: string[] }>; searchParams: Promise<Record<string, string | string[] | undefined>> }
const isSection = (value: string): value is AdminSection => (ADMIN_SECTIONS as readonly string[]).includes(value)

export const dynamic = "force-dynamic"
export async function generateMetadata({ params }: Props) {
  const section = (await params).section?.[0] ?? "today"
  return { title: (section === "offers" ? "შეთავაზებები" : isSection(section) ? adminSectionLabels[section] : "ადმინი") + " — UNDA ადმინი", robots: { index: false, follow: false } }
}

export default async function AdminPage({ params, searchParams }: Props) {
  const [{ section: path = [] }, query] = await Promise.all([params, searchParams])
  const section = path[0] ?? "today", id = path[1]
  if ((section !== "offers" && !isSection(section)) || path[0] === "today" || path.length > (section === "people" ? 2 : 1)) notFound()
  const { user } = await requireInternalAdmin("/admin" + path.map(p => "/" + encodeURIComponent(p)).join(""))
  const pool = getDatabasePool(), current = monthRange(null)
  const text = (key: string) => typeof query[key] === "string" ? query[key] : ""
  const [today, pendingOffers] = await Promise.all([readToday(pool, current), countPendingOffers(pool)])
  const items = orderToday(today)
  const testing = testingPayments()

  let view
  if (section === "offers") {
    const person = text("person")
    const [offers, target] = await Promise.all([listOffers(pool), person ? readPerson(pool, person, current) : null])
    if (person && !target) notFound()
    view = <OffersView offers={offers} email={target?.person.email ?? ""} show={text("show")} issue={text("issue")} saved={text("saved")} />
  } else if (section === "people" && id) {
    const [detail, rate] = await Promise.all([readPerson(pool, decodeURIComponent(id), current), usdToGel()])
    if (!detail) notFound()
    view = <PersonView detail={detail} items={items.filter(i => i.ownerId === detail.person.id)} rate={rate} testing={testing} />
  } else if (section === "people") {
    view = <PeopleView people={await listPeople(pool, current)} search={text("q")} filter={text("show")} stats={studyAdmin(user)} />
  } else if (section === "money") {
    view = <MoneyView {...await readMoney(pool)} testing={testing} />
  } else if (section === "costs") {
    const month = monthRange(text("month"))
    const pilot = text("images") === "pilot"
    const [costs, images, rate] = await Promise.all([
      readMonthCosts(pool, month, monthRange(month.previous)), readImageCosts(pool, month, pilot), usdToGel(),
    ])
    view = <CostsView costs={costs} images={images} pilot={pilot} month={month} current={current.key} rate={rate} />
  } else if (section === "log") view = <LogView entries={await readLog(pool)} />
  else view = <TodayView items={items} pendingOffers={pendingOffers} facts={await readLastDay(pool)} saved={text("saved") === "1"} changed={text("issue") === "changed"} />

  return <AdminShell section={section} name={user.name || "ადმინი"} waiting={pendingOffers + items.filter(i => i.request?.status !== "working").length}>{view}</AdminShell>
}
