import type { Pool } from "pg"
import { currentWeek, isWeek } from "../../application/dashboard/model"
import { accountModes } from "../../blueprints/social/strategy/small-account"
import { languageEvidence } from "../../blueprints/social/strategy/language"
import type { WeekEvidence } from "../../blueprints/social/strategy/model"
import { prepareReview, ReviewConflict, type OwnerInsights } from "./social-strategy-store"

// Cabinet entitlement is the current approved checkout, not the separate
// workspace subscription. Reading insights must never renew a checkout.
const scope = `FROM brands b JOIN workspaces w ON w.id=b.workspace_id
  LEFT JOIN brand_profiles bp ON bp.brand_id=b.id
  JOIN sandbox_checkouts c ON c.workspace_id=w.id AND c.state='approved'
    AND c.demo_expired_at IS NULL AND c.demo_refund_at IS NULL AND c.cycle_end>now()
  WHERE w.owner_user_id=$1 AND b.id=$2 AND NOT coalesce(bp.archived,false)`
const headers = { "Cache-Control": "private, no-store" }
const error = (message: string, status: number) => Response.json({ message }, { status, headers })

// Invoked only after the cabinet's verified account and same-origin checks.
// Read private notes solely when their owner explicitly opens a week.
export async function cabinetInsights(pool: Pool, owner: string, form: FormData) {
  const brand = form.get("id"), week = form.get("week"), action = form.get("action")
  if (process.env.BILLING_MODE !== "flitt-sandbox") return error("წვდომა შეზღუდულია.", 403)
  if (typeof brand !== "string" || !brand || brand.length > 200 || !isWeek(week) || week > currentWeek() ||
      (action !== "insights.read" && action !== "insights.save")) return error("გადაამოწმეთ კვირა და ბრენდი.", 400)
  const c = await pool.connect()
  try {
    await c.query("BEGIN")
    const editing = action === "insights.save"
    const allowed = await c.query("SELECT b.id " + scope + (editing ? " FOR UPDATE OF w,b,c" : ""), [owner, brand])
    if (!allowed.rowCount) {
      await c.query("ROLLBACK")
      return error("გადაამოწმეთ ბრენდი და გამოწერა.", 403)
    }
    if (editing) await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["brand-confirm:" + brand])
    const { rows: [record] } = await c.query<{payload: WeekEvidence}>(
      "SELECT payload FROM social_week_reviews WHERE brand_id=$1 AND week_start=$2" + (editing ? " FOR UPDATE" : ""),
      [brand, week])
    const previous = record?.payload
    if (!editing) {
      await c.query("COMMIT")
      return Response.json({ week, reviewedAt: previous?.reviewedAt ?? null,
        followerLocations: previous?.followerLocations ?? [], inquiries: previous?.inquiries ?? [] }, { headers })
    }

    const raw = form.get("payload")
    if (typeof raw !== "string" || raw.length > 24000) throw Error()
    const input = JSON.parse(raw) as OwnerInsights
    if (!input || Object.keys(input).some(k => !["inquiries","followerLocations","expectedReviewedAt"].includes(k)) ||
        !(input.inquiries?.length || input.followerLocations?.length)) throw Error()
    const stamp = new Date(Math.max(Date.now(), (Date.parse(previous?.reviewedAt ?? "") || 0) + 1)).toISOString()
    const saved = prepareReview(previous, { ...input, week }, stamp, "client_screenshot")
    await c.query(`INSERT INTO social_week_reviews(brand_id,week_start,payload) VALUES($1,$2,$3::jsonb)
      ON CONFLICT(brand_id,week_start) DO UPDATE SET payload=excluded.payload,reviewed_at=now()`,
    [brand, week, JSON.stringify(saved)])
    await c.query("COMMIT")
    return Response.json({ saved:true, reviewedAt:stamp }, { headers })
  } catch (e) {
    await c.query("ROLLBACK")
    if (e instanceof ReviewConflict) return error(e.message, 409)
    return error("ჩანაწერი ვერ შეინახა. გადაამოწმეთ ველები და განაახლეთ კვირა.", 422)
  } finally { c.release() }
}

export function cabinetAdvice(reviews: WeekEvidence[], week: string, now: Date) {
  const applicable = reviews.filter(r => r.week <= week && r.week <= currentWeek(now))
  // A missing or ambiguous profile cannot contribute a geographic claim.
  const signals = languageEvidence(["instagram","facebook","linkedin"].map(channel => ({
    channel, url: null, text: "", availability: "unknown", capturedAt: now.toISOString(),
  })), applicable, "ka")
  return accountModes(applicable, signals, week).flatMap(mode => {
    const geo = signals.find(s => s.channel === mode.channel)?.followerLocations
    if (!geo && !mode.loggedCases) return []
    const advice: string[] = []
    if (mode.followUp.pending) advice.push("ჯერ უპასუხეთ იმ ადამიანებს, რომელთა კითხვებიც ღიაა.")
    if (mode.topics.size || mode.topics.viewing)
      advice.push("მომდევნო საუბრისთვის მოამზადეთ პროდუქტის ნამდვილი გამოსახულება ზუსტი ზომებით და მიუთითეთ, როგორ შეიძლება მისი ნახვა.")
    if (mode.topics.price || mode.topics.shipping || mode.topics.order || mode.topics.availability)
      advice.push("შეძენით დაინტერესებულ ადამიანს გაუზიარეთ გადამოწმებული ფასი, ხელმისაწვდომობა და მიწოდების პირობები.")
    if (mode.origins.collaboration || mode.origins.event)
      advice.push("პარტნიორთან ერთად კიდევ ერთი თემის გამოცდა ღირს. ცალკე ჩაინიშნეთ, ვინ დაგიკავშირდათ თანამშრომლობის შემდეგ.")
    if (mode.loggedCases && !advice.length) advice.push("მომდევნო პოსტისთვის აირჩიეთ ერთი რეალური შეკითხვა. პასუხი ისე აჩვენეთ, რომ ავტორის ამოცნობა შეუძლებელი იყოს.")
    const places = geo ? [geo.countries, geo.cities].map(list => [...list].sort((a,b) => b.value-a.value)[0])
      .flatMap(row => row ? [row.name + " · " + row.value + (geo.unit === "percent" ? "%" : " მიმდევარი")] : []) : []
    return [{ channel:mode.channel, logged:mode.loggedCases, pending:mode.followUp.pending ?? 0,
      asOf:geo?.asOf, places, advice }]
  })
}

export async function cabinetRecommendations(pool: Pool, owner: string, brand: string, week: string, now = new Date()) {
  if (process.env.BILLING_MODE !== "flitt-sandbox" || !isWeek(week)) return []
  const until = currentWeek(now)
  // Keep existing plans immutable. No raw questions, contact identifiers,
  // handles or summaries are passed to the client component or printed.
  const result = await pool.query<{ payload: WeekEvidence }>(
    `SELECT r.payload FROM social_week_reviews r JOIN (SELECT b.id ${scope}) own ON own.id=r.brand_id
     WHERE r.week_start <= $3::date AND r.week_start >= $3::date - 49 ORDER BY r.week_start DESC LIMIT 8`,
    [owner, brand, week < until ? week : until])
  return cabinetAdvice(result.rows.map(r => r.payload), week, now)
}
