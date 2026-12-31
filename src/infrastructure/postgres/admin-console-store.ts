import type { Pool, PoolClient } from "pg"
import { effectivePublishResults } from "./social-reconciliation-store"
import {
  planName, requestLabels, segmentOf, stageLabels, summarizeCosts, summarizePromptCache, CLIENT_COST_LIMIT_USD, NO_OWNER,
  type CostSummary, type PromptCacheSummary, type Month, type Segment, type Stage, type TodayItem, type UsageRow,
} from "../../application/admin-console/model"
import { LONG_CONTEXT_TOKENS } from "../../application/admin-console/prices"

type Db = Pool | PoolClient
const iso = (value: Date | null) => value?.toISOString() ?? null

// Entitlement as the cabinet reads it. The admin never expires, renews or refunds
// anything by looking, so it repeats the condition instead of calling membership().
const CURRENT = `c.state='approved' AND c.demo_refund_at IS NULL AND c.demo_expired_at IS NULL AND c.cycle_start<=now() AND c.cycle_end>now()`

// Only sandbox orders have catalogue billing periods. The projection supplies a
// compatibility period to older readers, never a basis for pricing an offer.
const CATALOGUE_PERIOD = `CASE WHEN c.merchant_id NOT IN ('bog','grant') THEN c.access_period END`
const SOURCE = `CASE WHEN c.merchant_id IN ('bog','grant') THEN c.merchant_id ELSE 'test' END`
type Source = "bog" | "grant" | "test"

// ---- Model usage --------------------------------------------------------------

export async function readUsage(db: Db, scope: { from?: string; to?: string; owner?: string; freeStudy?: boolean } = {}): Promise<UsageRow[]> {
  const { rows } = await db.query<{
    day: string; owner_id: string | null; brand_id: string | null; stage: Stage; model: string
    outcome: UsageRow["outcome"]; free_study: boolean; metered: boolean; long: boolean; calls: number
    reported: boolean; media_review: boolean; extended: string
    invoice_usd: string | null; input: string; cached: string; written: string; output: string; seconds: string; searches: number
  }>(`SELECT to_char(occurred_at AT TIME ZONE 'Asia/Tbilisi','YYYY-MM-DD') AS day, owner_id, brand_id, stage, model, outcome,
      free_study, metered, input_tokens>$5 AS long,
      cache_write_12h_tokens IS NOT NULL AS reported, step='material_review' AS media_review,
      count(*)::int AS calls, sum(input_tokens) AS input,
      -- Bound each receipt before aggregation. An excessive write count on
      -- one call cannot consume ordinary input from another call.
      sum(least(cached_tokens,greatest(0,input_tokens-cache_write_tokens))) AS cached,
      sum(least(cache_write_tokens,input_tokens)) AS written,
      sum(least(coalesce(cache_write_12h_tokens,0),input_tokens)) AS extended, sum(output_tokens) AS output, coalesce(sum(audio_seconds),0) AS seconds,
      sum(search_calls)::int AS searches, sum(invoice_usd) FILTER (WHERE stage='videos' AND metered) AS invoice_usd
    FROM model_usage
    WHERE ($1::timestamptz IS NULL OR occurred_at>=$1) AND ($2::timestamptz IS NULL OR occurred_at<$2)
      AND ($3::text IS NULL OR owner_id=$3) AND ($4::boolean IS NULL OR free_study=$4)
    -- A missing video estimate cannot disappear into a priced group.
    GROUP BY 1,2,3,4,5,6,7,8,9,10,11,(invoice_usd IS NULL)`,
  [scope.from ?? null, scope.to ?? null, scope.owner ?? null, scope.freeStudy ?? null, LONG_CONTEXT_TOKENS])
  return rows.map(r => ({
    day: r.day, ownerId: r.owner_id, brandId: r.brand_id, stage: r.stage, model: r.model, outcome: r.outcome,
    cacheReported: r.reported, mediaReview: r.media_review, cacheWrite12h: Number(r.extended),
    invoiceUsd: r.invoice_usd === null ? null : Number(r.invoice_usd),
    freeStudy: r.free_study, metered: r.metered, long: r.long, calls: r.calls,
    input: Number(r.input), cached: Number(r.cached), cacheWrite: Number(r.written), output: Number(r.output), seconds: Number(r.seconds), searches: r.searches,
  }))
}

export type MonthCosts = {
  summary: CostSummary; promptCache: PromptCacheSummary; previousUsd: number
  people: Map<string, { name: string; email: string; plan: string | null; period: string | null }>
  /** Free studies finished this month and everything their models cost, failed attempts included. */
  studies: { finished: number; usd: number }
  /** People whose first payment came this month after a free study. */
  converted: number
}
export async function readMonthCosts(pool: Pool, month: Month, previous: Month): Promise<MonthCosts> {
  const [rows, before, free, studies, people] = await Promise.all([
    readUsage(pool, month),
    readUsage(pool, previous),
    readUsage(pool, { freeStudy: true }),
    pool.query<{ owner_id: string }>("SELECT owner_id FROM free_studies WHERE status='ready' AND completed_at>=$1 AND completed_at<$2", [month.from, month.to]),
    pool.query<{ id: string; name: string; email: string; plan: string | null; period: string | null; converted: boolean }>(`
      SELECT u.id,u.name,u.email,c.access_plan AS plan,${CATALOGUE_PERIOD} AS period,
        coalesce(first.at>=$1 AND first.at<$2 AND f.completed_at<=first.at,false) AS converted
      FROM auth_user u LEFT JOIN workspaces w ON w.owner_user_id=u.id
      LEFT JOIN billing_access c ON c.workspace_id=w.id AND ${CURRENT}
      LEFT JOIN LATERAL (SELECT min(cycle_start) AS at FROM billing_access WHERE workspace_id=w.id AND merchant_id='bog' AND state='approved') first ON true
      LEFT JOIN free_studies f ON f.owner_id=u.id`, [month.from, month.to]),
  ])
  const finished = new Set(studies.rows.map(r => r.owner_id))
  const studyRows = free.filter(row => row.ownerId && finished.has(row.ownerId))
  return {
    summary: summarizeCosts(rows), promptCache: summarizePromptCache(rows), previousUsd: summarizeCosts(before).usd,
    people: new Map(people.rows.map(p => [p.id, p])),
    studies: { finished: finished.size, usd: summarizeCosts(studyRows).usd },
    converted: people.rows.filter(p => p.converted).length,
  }
}

// ---- People --------------------------------------------------------------------

export type Person = {
  id: string; name: string; email: string; joinedAt: string; segment: Segment
  brands: string[]; plan: string | null; period: string | null; renewsAt: string | null; renews: boolean
  source: Source | null; lastSeenAt: string | null; monthUsd: number; totalUsd: number
}
export async function listPeople(pool: Pool, month: Month, id?: string): Promise<Person[]> {
  const [{ rows }, usage] = await Promise.all([
    pool.query<{
      id: string; name: string; email: string; verified: boolean; joined: Date; brands: string[]
      study: "running" | "ready" | "failed" | null; stale: boolean; plan: string | null; period: string | null
      source: Source | null; cycle_end: Date | null; renews: boolean; refund: boolean; ever: boolean; seen: Date | null
    }>(`SELECT u.id,u.name,u.email,u."emailVerified" AS verified,u."createdAt" AS joined,
        coalesce((SELECT array_agg(p.name ORDER BY b.created_at) FROM brands b JOIN brand_profiles p ON p.brand_id=b.id
          WHERE b.workspace_id=w.id AND NOT p.archived),'{}') AS brands,
        f.status AS study, coalesce(f.status='running' AND f.lease_until<=now(),false) AS stale,
        c.access_plan AS plan,${CATALOGUE_PERIOD} AS period,CASE WHEN c.id IS NOT NULL THEN ${SOURCE} END AS source,c.cycle_end,coalesce(c.demo_renew,false) AS renews,
        EXISTS(SELECT 1 FROM billing_access x WHERE x.workspace_id=w.id AND x.refund_requested_at IS NOT NULL AND x.demo_refund_at IS NULL) AS refund,
        EXISTS(SELECT 1 FROM billing_access x WHERE x.workspace_id=w.id AND x.cycle_start IS NOT NULL) AS ever,
        (SELECT max(s."updatedAt") FROM auth_session s WHERE s."userId"=u.id) AS seen
      FROM auth_user u LEFT JOIN workspaces w ON w.owner_user_id=u.id LEFT JOIN free_studies f ON f.owner_id=u.id
      LEFT JOIN billing_access c ON c.workspace_id=w.id AND ${CURRENT}
      WHERE $1::text IS NULL OR u.id=$1 ORDER BY u."createdAt" DESC,u.id`, [id ?? null]),
    readUsage(pool, id ? { owner: id } : {}),
  ])
  const perOwner = Map.groupBy(usage, row => row.ownerId)
  return rows.map(r => {
    const own = perOwner.get(r.id) ?? []
    return {
      id: r.id, name: r.name, email: r.email, joinedAt: r.joined.toISOString(), brands: r.brands,
      segment: segmentOf({ emailVerified: r.verified, study: r.study ? { status: r.study, stale: r.stale } : null,
        paying: !!r.plan, refundWaiting: r.refund, everPaid: r.ever }),
      plan: r.plan, period: r.period, source: r.source, renewsAt: iso(r.cycle_end), renews: r.renews, lastSeenAt: iso(r.seen),
      monthUsd: summarizeCosts(own.filter(row => row.day.startsWith(month.key))).usd, totalUsd: summarizeCosts(own).usd,
    }
  })
}

export type Order = {
  id: string; ownerId: string; person: string; source: Source; plan: string; period: string; amountGel: number
  state: "created" | "processing" | "approved" | "declined" | "expired" | "reversed"
  createdAt: string; cycleStart: string | null; cycleEnd: string | null; renewal: boolean; renews: boolean
  current: boolean; refundRequestedAt: string | null; refundedAt: string | null
}
async function listOrders(db: Db, where: string, params: unknown[]): Promise<Order[]> {
  const { rows } = await db.query<{
    id: string; owner: string; person: string; source: Source; plan: string; period: string; amount: number; state: Order["state"]
    created_at: Date; cycle_start: Date | null; cycle_end: Date | null; renewal: boolean; renews: boolean; current: boolean
    refund_requested_at: Date | null; demo_refund_at: Date | null
  }>(`SELECT c.id,u.id AS owner,u.name AS person,${SOURCE} AS source,c.plan,c.period,c.amount,c.state,c.created_at,c.cycle_start,c.cycle_end,
      c.renewal_of IS NOT NULL AS renewal,c.demo_renew AS renews,(${CURRENT}) IS TRUE AS current,c.refund_requested_at,c.demo_refund_at
    FROM billing_access c JOIN workspaces w ON w.id=c.workspace_id JOIN auth_user u ON u.id=w.owner_user_id ${where}`, params)
  return rows.map(r => ({ id: r.id, ownerId: r.owner, person: r.person, source: r.source, plan: r.plan, period: r.period, amountGel: r.amount / 100, state: r.state,
    createdAt: r.created_at.toISOString(), cycleStart: iso(r.cycle_start), cycleEnd: iso(r.cycle_end), renewal: r.renewal, renews: r.renews,
    current: r.current, refundRequestedAt: iso(r.refund_requested_at), refundedAt: iso(r.demo_refund_at) }))
}

export type PersonDetail = {
  person: Person
  study: { status: string; stale: boolean; error: string; startedAt: string; finishedAt: string | null; attempts: number; stage: string } | null
  brands: { id: string; name: string; website: string; archived: boolean; strategy: string | null; week: string | null; posts: string | null; usd: number }[]
  orders: Order[]
  requests: { id: string; kind: string; status: string; brand: string; note: string; createdAt: string }[]
  connections: { channel: string; name: string; status: string | null; canPublish: boolean }[]
  publishing: { published: number; unresolved: number; failed: number }
  costs: CostSummary; months: { key: string; usd: number }[]
}
export async function readPerson(pool: Pool, id: string, month: Month): Promise<PersonDetail | null> {
  const person = (await listPeople(pool, month, id))[0]
  if (!person) return null
  const [usage, study, brands, orders, requests, connections, publishing] = await Promise.all([
    readUsage(pool, { owner: id }),
    pool.query(`SELECT status,status='running' AND lease_until<=now() AS stale,error,created_at,completed_at,attempts,
      coalesce(input#>>'{flow,stage}','') AS stage FROM free_studies WHERE owner_id=$1`, [id]),
    pool.query(`SELECT b.id,coalesce(p.name,'უსახელო ბრენდი') AS name,coalesce(p.website,'') AS website,coalesce(p.archived,false) AS archived,
        s.status AS strategy,r.status AS week,x.status AS posts
      FROM brands b JOIN workspaces w ON w.id=b.workspace_id LEFT JOIN brand_profiles p ON p.brand_id=b.id
      LEFT JOIN LATERAL (SELECT status FROM social_strategies WHERE brand_id=b.id ORDER BY updated_at DESC,revision DESC LIMIT 1) s ON true
      LEFT JOIN LATERAL (SELECT id,status FROM weekly_planning_runs WHERE brand_id=b.id ORDER BY updated_at DESC,version DESC LIMIT 1) r ON true
      LEFT JOIN weekly_post_batches x ON x.run_id=r.id
      WHERE w.owner_user_id=$1 ORDER BY 4,b.created_at`, [id]),
    listOrders(pool, "WHERE u.id=$1 ORDER BY c.created_at DESC,c.id", [id]),
    pool.query("SELECT id,kind,status,brand_name,note,created_at FROM cabinet_site_requests WHERE owner_id=$1 ORDER BY created_at DESC", [id]),
    pool.query(`SELECT a.channel,coalesce(a.display_name,a.username,'') AS name,b.connection_status AS status,coalesce(b.can_publish,false) AS can_publish
      FROM social_publishing_accounts a JOIN brands d ON d.id=a.brand_id JOIN workspaces w ON w.id=d.workspace_id
      LEFT JOIN social_provider_account_bindings b ON b.publishing_account_id=a.id AND b.binding_status='active'
      WHERE w.owner_user_id=$1 ORDER BY a.channel,a.created_at`, [id]),
    readPublishing(pool, id),
  ])
  const costs = summarizeCosts(usage), s = study.rows[0]
  const perBrand = new Map(costs.byBrand.map(b => [b.key, b.usd]))
  const perMonth = Map.groupBy(usage, row => row.day.slice(0, 7))
  return {
    person, costs, orders, publishing,
    study: s ? { status: s.status, stale: s.stale, error: s.error, startedAt: s.created_at.toISOString(), finishedAt: iso(s.completed_at), attempts: s.attempts, stage: s.stage } : null,
    brands: brands.rows.map(b => ({ id: b.id, name: b.name, website: b.website, archived: b.archived, strategy: b.strategy, week: b.week, posts: b.posts, usd: perBrand.get(b.id) ?? 0 })),
    requests: requests.rows.map(r => ({ id: r.id, kind: r.kind, status: r.status, brand: r.brand_name, note: r.note, createdAt: r.created_at.toISOString() })),
    connections: connections.rows.map(c => ({ channel: c.channel, name: c.name, status: c.status, canPublish: c.can_publish })),
    months: [...perMonth].map(([key, rows]) => ({ key, usd: summarizeCosts(rows).usd })).sort((a, b) => b.key.localeCompare(a.key)),
  }
}

// ---- Publishing -----------------------------------------------------------------

// One line per scheduled post, with its latest outcome. A failure followed by a
// successful retry is not a failure any more.
const LATEST_OUTCOMES = `latest AS (
  SELECT DISTINCT ON (a.schedule_id) a.schedule_id,o.status,o.recorded_at,s.brand_id
  FROM social_publish_attempts a JOIN publish_outcomes o ON o.attempt_id=a.id JOIN social_content_schedules s ON s.id=a.schedule_id
  WHERE NOT EXISTS (SELECT 1 FROM social_content_schedule_events e WHERE e.schedule_id=s.id AND e.event_type='cancelled')
  ORDER BY a.schedule_id,(o.status='published') DESC,a.attempt_number DESC)`

export async function readPublishing(db: Db, owner: string) {
  const { rows: [r] } = await db.query<{ published: number; unresolved: number; failed: number }>(`WITH ${effectivePublishResults()}, ${LATEST_OUTCOMES}
    SELECT count(*) FILTER (WHERE l.status='published')::int AS published, count(*) FILTER (WHERE l.status='unknownOutcome')::int AS unresolved,
      count(*) FILTER (WHERE l.status IN ('retryableFailure','permanentFailure'))::int AS failed
    FROM latest l JOIN brands b ON b.id=l.brand_id JOIN workspaces w ON w.id=b.workspace_id WHERE w.owner_user_id=$1`, [owner])
  return r!
}

// ---- Today ----------------------------------------------------------------------

export async function readToday(pool: Pool, month: Month): Promise<TodayItem[]> {
  const [requests, refunds, payments, offerIssues, studies, work, posts, usage] = await Promise.all([
    pool.query(`SELECT r.id,r.kind,r.status,r.brand_name,r.site_host,r.plan,r.period,r.note,r.created_at,u.id AS owner,u.name AS person,
        EXISTS (SELECT 1 FROM personal_offers o WHERE o.workspace_id=r.workspace_id AND o.starts_at=r.cycle_start) AS personal,
        CASE WHEN p.archived THEN 'ბრენდი არქივშია'
          WHEN p.name<>r.brand_name OR p.site_state<>r.site_state THEN 'მოთხოვნის შემდეგ ბრენდის პროფილი შეიცვალა'
          WHEN NOT EXISTS (SELECT 1 FROM billing_access c WHERE c.workspace_id=r.workspace_id AND ${CURRENT} AND c.refund_requested_at IS NULL)
            THEN 'მოქმედი გამოწერა აღარ აქვს' END AS warning
      FROM cabinet_site_requests r JOIN auth_user u ON u.id=r.owner_id LEFT JOIN brand_profiles p ON p.brand_id=r.brand_id
      WHERE r.status IN ('pending','working')`),
    // The refund worker runs by itself. A person looks only when it has not managed for an hour.
    pool.query(`SELECT c.id,c.amount,c.refund_requested_at AS at,u.id AS owner,u.name AS person
      FROM sandbox_checkouts c JOIN workspaces w ON w.id=c.workspace_id JOIN auth_user u ON u.id=w.owner_user_id
      WHERE c.refund_requested_at<now()-interval '1 hour' AND c.demo_refund_at IS NULL AND c.state='approved'`),
    pool.query(`SELECT e.event_digest AS id,e.category,e.event_status,e.received_at AS at,e.order_id,u.id AS owner,u.name AS person
      FROM flitt_test_events e LEFT JOIN sandbox_checkouts c ON c.id=e.order_id AND c.merchant_id=e.merchant_id
      LEFT JOIN workspaces w ON w.id=c.workspace_id LEFT JOIN auth_user u ON u.id=w.owner_user_id WHERE e.needs_review
      UNION ALL SELECT c.id,'stuck',c.state,c.created_at,c.id,u.id,u.name
      FROM sandbox_checkouts c JOIN workspaces w ON w.id=c.workspace_id JOIN auth_user u ON u.id=w.owner_user_id
      WHERE c.state='processing' AND c.created_at<now()-interval '2 hours'`),
    pool.query(`SELECT o.id,o.status,o.amount,u.id AS owner,u.name AS person,
        coalesce(o.refund_requested_at,p.created_at,o.created_at) AS at
      FROM personal_offers o JOIN workspaces w ON w.id=o.workspace_id JOIN auth_user u ON u.id=w.owner_user_id
      LEFT JOIN LATERAL (SELECT created_at FROM offer_payments WHERE offer_id=o.id ORDER BY created_at DESC LIMIT 1) p ON true
      WHERE o.status='review' OR (o.status='refund_pending' AND o.refund_requested_at<now()-interval '1 hour')
        OR (o.status='processing' AND p.created_at<now()-interval '2 hours')`),
    // "insufficient" and "unavailable" wait for the client, who sees what to add.
    pool.query(`SELECT f.owner_id AS owner,u.name AS person,coalesce(p.name,f.input->>'name','') AS brand,f.attempts,
        coalesce(f.lease_until,f.created_at) AS at,f.status,coalesce(f.input#>>'{flow,stage}','') AS stage
      FROM free_studies f JOIN auth_user u ON u.id=f.owner_id LEFT JOIN brand_profiles p ON p.brand_id=f.brand_id
      WHERE (f.status='failed' AND f.error IN ('technical','busy')) OR (f.status='running' AND f.lease_until<=now())`),
    pool.query(`SELECT u.id AS owner,u.name AS person,coalesce(p.name,'') AS brand,s.status='failed' AS strategy,r.status='failed' AS week,x.status='failed' AS posts,
        least(CASE WHEN s.status='failed' THEN s.updated_at END,CASE WHEN r.status='failed' THEN r.updated_at END,CASE WHEN x.status='failed' THEN x.updated_at END) AS at
      FROM brands b JOIN workspaces w ON w.id=b.workspace_id JOIN auth_user u ON u.id=w.owner_user_id
      JOIN billing_access c ON c.workspace_id=w.id AND ${CURRENT} LEFT JOIN brand_profiles p ON p.brand_id=b.id
      LEFT JOIN LATERAL (SELECT status,updated_at FROM social_strategies WHERE brand_id=b.id ORDER BY updated_at DESC,revision DESC LIMIT 1) s ON true
      LEFT JOIN LATERAL (SELECT id,status,updated_at FROM weekly_planning_runs WHERE brand_id=b.id ORDER BY updated_at DESC,version DESC LIMIT 1) r ON true
      LEFT JOIN weekly_post_batches x ON x.run_id=r.id
      WHERE NOT coalesce(p.archived,false) AND 'failed' IN (s.status,r.status,x.status)`),
    pool.query(`WITH ${effectivePublishResults()}, ${LATEST_OUTCOMES}
      SELECT u.id AS owner,u.name AS person,coalesce(p.name,'') AS brand,min(l.recorded_at) AS at,
        count(*) FILTER (WHERE l.status='unknownOutcome')::int AS unresolved,count(*) FILTER (WHERE l.status<>'unknownOutcome')::int AS failed
      FROM latest l JOIN brands b ON b.id=l.brand_id JOIN workspaces w ON w.id=b.workspace_id JOIN auth_user u ON u.id=w.owner_user_id
      LEFT JOIN brand_profiles p ON p.brand_id=b.id
      WHERE l.status IN ('unknownOutcome','retryableFailure','permanentFailure') GROUP BY u.id,u.name,p.name,b.id`),
    readUsage(pool, month),
  ])
  const items: TodayItem[] = []
  for (const r of requests.rows) items.push({ key: "request-" + r.id, kind: "request", since: r.created_at.toISOString(), ownerId: r.owner, person: r.person,
    title: `${requestLabels[r.kind]}: ${r.brand_name}`, detail: [`${planName(r.plan)}, ${r.personal ? "პერსონალური შეთავაზება" : r.period === "year" ? "წლიური" : "თვიური"}`, r.site_host, r.warning].filter(Boolean).join(" · "),
    note: r.note, request: { id: r.id, status: r.status, label: requestLabels[r.kind]! } })
  for (const r of refunds.rows) items.push({ key: "refund-" + r.id, kind: "refund", since: r.at.toISOString(), ownerId: r.owner, person: r.person,
    title: `თანხა ჯერ არ დაბრუნებულა: ${r.amount / 100} ₾`, detail: "სისტემა თავად ცდის. შეამოწმე შეკვეთა Flitt-ის პორტალზე." })
  for (const r of payments.rows) items.push({ key: "payment-" + r.id, kind: "payment", since: r.at.toISOString(), ownerId: r.owner, person: r.person ?? "უცნობი შეკვეთა",
    title: r.category === "chargeback" ? "კლიენტმა გადახდა ბანკში გაასაჩივრა" : r.category === "stuck" ? "გადახდის შედეგი ორ საათზე მეტია უცნობია" : "შეტყობინება უცნობ შეკვეთაზე",
    detail: "შეკვეთა " + r.order_id, ...(r.category === "stuck" ? {} : { event: r.id }) })
  for (const r of offerIssues.rows) items.push({ key: "offer-" + r.id, kind: r.status === "refund_pending" ? "refund" : "payment",
    since: r.at.toISOString(), ownerId: r.owner, person: r.person,
    title: r.status === "refund_pending" ? "დაბრუნება ჯერ არ დადასტურებულა" : "პერსონალური შეთავაზების გადახდა გადასამოწმებელია",
    detail: "საქართველოს ბანკი · " + r.amount / 100 + " ₾" })
  for (const r of studies.rows) items.push({ key: "study-" + r.owner, kind: "study", since: r.at.toISOString(), ownerId: r.owner, person: r.person,
    title: `უფასო კვლევა ტექნიკურად ჩავარდა${r.brand ? ": " + r.brand : ""}`, detail: `ცდა ${r.attempts}. შეჩერდა ეტაპზე: ${studyStage(r.stage)}. კლიენტს თავიდან გაშვება შეუძლია.` })
  for (const r of work.rows) items.push({ key: "work-" + r.owner + r.brand, kind: "work", since: r.at.toISOString(), ownerId: r.owner, person: r.person,
    title: `სამუშაო შეჩერდა${r.brand ? ": " + r.brand : ""}`, detail: [r.strategy && "სტრატეგია", r.week && "კვირის გეგმა", r.posts && "პოსტები"].filter(Boolean).join(", ") + " ვერ მომზადდა." })
  for (const r of posts.rows) items.push({ key: "publish-" + r.owner + r.brand, kind: "publish", since: r.at.toISOString(), ownerId: r.owner, person: r.person,
    title: `პოსტი ვერ გამოქვეყნდა${r.brand ? ": " + r.brand : ""}`, detail: [r.failed && `ჩავარდა ${r.failed}`, r.unresolved && `შედეგი უცნობია ${r.unresolved}`].filter(Boolean).join(", ") })
  const owners = summarizeCosts(usage).byOwner.filter(o => o.key !== NO_OWNER && o.usd > CLIENT_COST_LIMIT_USD)
  if (owners.length) {
    const names = await pool.query<{ id: string; name: string }>("SELECT id,name FROM auth_user WHERE id=ANY($1)", [owners.map(o => o.key)])
    for (const o of owners) items.push({ key: "cost-" + o.key, kind: "cost", since: month.from, ownerId: o.key, person: names.rows.find(n => n.id === o.key)?.name ?? "",
      title: `ამ თვის ხარჯი ${CLIENT_COST_LIMIT_USD} დოლარს გადასცდა`, detail: `მოდელებში $${o.usd.toFixed(2)} დაიხარჯა.` })
  }
  return items
}
export function studyStage(stage: string) {
  return ({ discovery: stageLabels.study, market: "კონკურენტების ძიება", buyer: "მყიდველების აღწერა", post: "მზა პოსტი", polish: "რედაქტორის შემოწმება", strategy: stageLabels.strategy, planning: stageLabels.week, week: stageLabels.week, creative: stageLabels.ideas } as Record<string, string>)[stage] ?? "დასაწყისი"
}

export type DayFacts = { registered: number; studies: number; payments: number; usd: number }
export async function readLastDay(pool: Pool, now = new Date()): Promise<DayFacts> {
  const since = new Date(now.getTime() - 86_400_000)
  const [{ rows: [r] }, usage] = await Promise.all([
    pool.query<Omit<DayFacts, "usd">>(`SELECT (SELECT count(*)::int FROM auth_user WHERE "createdAt">=$1) AS registered,
      (SELECT count(*)::int FROM free_studies WHERE completed_at>=$1) AS studies,
      (SELECT count(*)::int FROM offer_events WHERE event='paid' AND occurred_at>=$1) AS payments`, [since]),
    readUsage(pool, { from: since.toISOString() }),
  ])
  return { ...r!, usd: summarizeCosts(usage).usd }
}

// ---- Money -----------------------------------------------------------------------

export async function readMoney(pool: Pool) {
  const [current, recent, testOrders, credits] = await Promise.all([
    listOrders(pool, `WHERE ${CURRENT} ORDER BY c.cycle_end,c.id`, []),
    listOrders(pool, "WHERE c.merchant_id IN ('bog','grant') ORDER BY c.created_at DESC,c.id LIMIT 60", []),
    listOrders(pool, "WHERE c.merchant_id NOT IN ('bog','grant') ORDER BY c.created_at DESC,c.id LIMIT 60", []),
    // Test top-ups are not receipts and never join billing_access.
    pool.query<{ orders: number; automatic: number; quantity: string; amount: string }>(`
      SELECT count(*)::int AS orders, (count(*) FILTER (WHERE automatic))::int AS automatic,
        coalesce(sum(quantity),0) AS quantity, coalesce(sum(amount),0) AS amount
      FROM sandbox_credit_orders WHERE state='approved' AND checked_at IS NOT NULL`),
  ])
  return { current, recent, testOrders, testCredits: credits.rows[0]! }
}

// ---- Log -------------------------------------------------------------------------

export type LogEntry = { id: string; at: string; kind: "person" | "study" | "payment" | "request" | "publish" | "admin"; ownerId: string | null; person: string; text: string }
export async function readLog(pool: Pool, limit = 120): Promise<LogEntry[]> {
  const { rows } = await pool.query<{ id: string; at: Date; kind: LogEntry["kind"]; owner: string | null; person: string | null; code: string; extra: string | null }>(`
    WITH ${effectivePublishResults()}
    SELECT * FROM (
      SELECT 'u'||id AS id,"createdAt" AS at,'person' AS kind,id AS owner,name AS person,'registered' AS code,NULL AS extra FROM auth_user
      UNION ALL SELECT 'f'||f.owner_id,coalesce(f.completed_at,f.created_at),'study',u.id,u.name,'study.'||f.status,NULL
        FROM free_studies f JOIN auth_user u ON u.id=f.owner_id
      UNION ALL SELECT 'c'||c.id,coalesce(c.checked_at,c.created_at),'payment',u.id,u.name,
          'test.'||CASE WHEN c.renewal_of IS NOT NULL AND c.state='approved' THEN 'payment.renewed' ELSE 'payment.'||c.state END,(c.amount/100.0)::float8::text
        FROM sandbox_checkouts c JOIN workspaces w ON w.id=c.workspace_id JOIN auth_user u ON u.id=w.owner_user_id
      UNION ALL SELECT 'r'||c.id,coalesce(c.demo_refund_at,c.refund_requested_at),'payment',u.id,u.name,
          'test.'||CASE WHEN c.demo_refund_at IS NULL THEN 'refund.requested' ELSE 'refund.done' END,(c.amount/100.0)::float8::text
        FROM sandbox_checkouts c JOIN workspaces w ON w.id=c.workspace_id JOIN auth_user u ON u.id=w.owner_user_id
        WHERE c.demo_refund_at IS NOT NULL OR c.refund_requested_at IS NOT NULL
      UNION ALL SELECT 'o'||e.event_id,e.occurred_at,'admin',u.id,coalesce(u.name,o.email),
          'offer.'||e.event,concat_ws(' · ',a.email,(o.amount/100.0)::float8::text||' ₾')
        FROM offer_events e JOIN personal_offers o ON o.id=e.offer_id LEFT JOIN auth_user a ON a.id=e.actor
        LEFT JOIN workspaces w ON w.id=o.workspace_id LEFT JOIN auth_user u ON u.id=w.owner_user_id
      UNION ALL SELECT 'q'||r.id,r.created_at,'request',u.id,u.name,'request.new',r.kind FROM cabinet_site_requests r JOIN auth_user u ON u.id=r.owner_id
      UNION ALL SELECT 'p'||o.id,o.recorded_at,'publish',u.id,u.name,'publish.'||o.status,p.name
        FROM publish_outcomes o JOIN social_publish_attempts a ON a.id=o.attempt_id JOIN social_content_schedules s ON s.id=a.schedule_id
        JOIN brands b ON b.id=s.brand_id JOIN workspaces w ON w.id=b.workspace_id JOIN auth_user u ON u.id=w.owner_user_id LEFT JOIN brand_profiles p ON p.brand_id=b.id
      UNION ALL SELECT 'a'||a.id,a.created_at,'admin',u.id,u.name,a.action,a.actor_email FROM admin_actions a LEFT JOIN auth_user u ON u.id=a.owner_id
    ) events ORDER BY at DESC,id LIMIT $1`, [limit])
  return rows.map(r => ({ id: r.id, at: r.at.toISOString(), kind: r.kind, ownerId: r.owner, person: r.person ?? "—", text: logText(r.code, r.extra) }))
}
function logText(code: string, extra: string | null): string {
  if (code.startsWith("test.")) return "სატესტო · " + logText(code.slice(5), extra)
  if (code.startsWith("offer.")) {
    const events: Record<string, string> = {
      created: "შეთავაზება შეიქმნა", claimed: "მიმღებმა დადასტურება მოითხოვა", approved: "მიმღები დადასტურდა",
      revoked: "შეთავაზება გაუქმდა", rejected: "მოთხოვნა უარყოფილია", granted: "უფასო წვდომა ჩაირთო",
      paid: "საქართველოს ბანკმა გადახდა დაადასტურა", emailed: "მიმღებს წერილი გაეგზავნა", email_failed: "წერილი ვერ გაიგზავნა",
      processing: "გადახდა მოწმდება", declined: "გადახდა უარყოფილია", review: "გადახდა გადასამოწმებელია",
      reserved: "გადახდის მოთხოვნა შეიქმნა", checkout: "გადახდის ბმული მზადაა", unissued_expired: "გადახდის მოთხოვნის ვადა ამოიწურა",
      refund_retry: "დაბრუნება ხელახლა მოითხოვეს", refund_requested: "დაბრუნება მოთხოვნილია", refunded: "თანხა დაბრუნდა", refund_check_required: "დაბრუნება გადასამოწმებელია",
      partial: "თანხის ნაწილი დაბრუნდა",
    }
    return (events[code.slice(6)] ?? "პერსონალური შეთავაზება") + (extra ? " · " + extra : "")
  }
  const gel = extra ? ` · ${extra} ₾` : "", brand = extra ? `: ${extra}` : ""
  return ({
    registered: "დარეგისტრირდა",
    "study.ready": "უფასო კვლევა დასრულდა", "study.failed": "უფასო კვლევა ჩავარდა", "study.running": "უფასო კვლევა დაიწყო",
    "payment.created": "გადახდის გვერდი გახსნა" + gel, "payment.processing": "გადახდა მუშავდება" + gel, "payment.approved": "გადახდა დადასტურდა" + gel,
    "payment.renewed": "გამოწერა განახლდა" + gel, "payment.declined": "გადახდა უარყოფილია" + gel, "payment.expired": "გადახდის ვადა გავიდა" + gel, "payment.reversed": "გადახდა გაუქმდა" + gel,
    "refund.requested": "თანხის დაბრუნება მოითხოვა" + gel, "refund.done": "თანხა დაბრუნდა" + gel,
    "request.new": `ახალი მოთხოვნა${extra ? ": " + (requestLabels[extra] ?? extra) : ""}`,
    "publish.published": "პოსტი გამოქვეყნდა" + brand, "publish.unknownOutcome": "გამოქვეყნების შედეგი უცნობია" + brand, "publish.confirming": "გამოქვეყნება დასტურდება" + brand,
    "publish.retryableFailure": "პოსტი ვერ გამოქვეყნდა, განმეორდება" + brand, "publish.permanentFailure": "პოსტი ვერ გამოქვეყნდა" + brand,
    "request.start": `მოთხოვნაზე მუშაობა დაიწყო (${extra})`, "request.complete": `მოთხოვნა დასრულდა (${extra})`,
    "request.close": `მოთხოვნა დაიხურა (${extra})`, "payment.reviewed": `გადახდის შეტყობინება გადამოწმდა (${extra})`,
  } as Record<string, string>)[code] ?? code
}

// ---- Actions -----------------------------------------------------------------------

const transitions = {
  "request.start": { from: ["pending"], to: "working" },
  "request.complete": { from: ["working"], to: "completed" },
  "request.close": { from: ["pending", "working"], to: "closed" },
} as const
export type AdminAction = keyof typeof transitions | "payment.reviewed"
export const isAdminAction = (value: string): value is AdminAction => value === "payment.reviewed" || Object.hasOwn(transitions, value)

/** False when someone else, often the client, has already changed the item. */
export async function applyAdminAction(pool: Pool, actor: string, action: AdminAction, target: string): Promise<boolean> {
  const c = await pool.connect()
  try {
    await c.query("BEGIN")
    const changed = action === "payment.reviewed"
      ? await c.query<{ owner: string | null }>(`UPDATE flitt_test_events e SET needs_review=false WHERE event_digest=$1 AND needs_review
          RETURNING (SELECT w.owner_user_id FROM sandbox_checkouts c JOIN workspaces w ON w.id=c.workspace_id WHERE c.id=e.order_id) AS owner`, [target])
      : await c.query<{ owner: string | null }>(`UPDATE cabinet_site_requests SET status=$2,updated_at=clock_timestamp()
          WHERE id=$1 AND status=ANY($3) RETURNING owner_id AS owner`, [target, transitions[action].to, transitions[action].from])
    if (changed.rowCount !== 1) { await c.query("ROLLBACK"); return false }
    await c.query("INSERT INTO admin_actions(actor_email,action,target,owner_id) VALUES($1,$2,$3,$4)", [actor, action, target, changed.rows[0]!.owner])
    await c.query("COMMIT")
    return true
  } catch (error) { await c.query("ROLLBACK"); throw error } finally { c.release() }
}
