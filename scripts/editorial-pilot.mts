/** Local snapshot for the January review. No social platform or model calls.
 * node --env-file=.env.local --import tsx scripts/editorial-pilot.mts --owner <owner-id>
 */
import { pathToFileURL } from "node:url"
import { createPostgresPool } from "../src/infrastructure/postgres/pool"
import type { Assignment, Take } from "../src/blueprints/social/creative/team"
import type { PostsBatch, PostsPayload } from "../src/blueprints/social/weekly-planning/posts"

const weeks = ["2026-12-21", "2026-12-28", "2027-01-04", "2027-01-11"]
const channels = ["facebook", "instagram", "linkedin"] as const
const arms = ["synthesis", "pair"] as const
const choices = ["A", "B", "both", "neither"] as const
export type Snapshot = {
  brand: string; week: string; version: number; step: PostsBatch["step"]
  approved: boolean; payload: PostsPayload
  confirmed?: { postKey: string; channel: string }[]
}

const query = `SELECT r.brand_id AS brand, to_char(r.week_start, 'YYYY-MM-DD') AS week,
  r.version, p.step, p.payload,
  (p.approved_at IS NOT NULL AND p.approved_by_user_id = r.owner_user_id) AS approved,
  coalesce((
    SELECT jsonb_agg(DISTINCT jsonb_build_object('postKey', i.post_key, 'channel', s.channel))
    FROM social_publication_inputs i
    JOIN social_content_schedules s ON s.publication_input_id=i.id AND s.brand_id=i.brand_id
    JOIN social_publish_attempts a ON a.schedule_id=s.id AND a.publishing_account_id=s.publishing_account_id
      AND a.channel=s.channel
    LEFT JOIN social_publish_results result ON result.attempt_id=a.id
    LEFT JOIN LATERAL (SELECT status FROM social_publish_reconciliations WHERE attempt_id=a.id
      ORDER BY (status<>'inconclusive') DESC,checked_at DESC,id DESC LIMIT 1) c ON true
    WHERE i.source_weekly_run_id=r.id AND i.brand_id=r.brand_id AND i.channel=s.channel
      AND (result.status='published' OR c.status='publicationFound')
  ), '[]'::jsonb) AS confirmed
  FROM weekly_planning_runs r JOIN weekly_post_batches p ON p.run_id = r.id
  WHERE r.owner_user_id = $1 AND r.week_start BETWEEN $2::date AND $3::date
    AND EXISTS (SELECT 1 FROM brands b JOIN workspaces w ON w.id = b.workspace_id
      WHERE b.id = r.brand_id AND w.owner_user_id = $1)
    AND (jsonb_typeof(p.payload #> '{team,pilot}') = 'object' OR p.payload #>> '{creative,mode}' = 'directed')
  ORDER BY r.brand_id, r.week_start, r.version`

function allowed<T extends string>(value: unknown, values: readonly T[]) {
  return values.find(v => value === v) ?? null
}

// The only projection allowed into the export. No free text, IDs, author
// rationales, draft copies or owner notes cross this boundary.
function observe({ payload, step, approved, confirmed }: Snapshot, key: string, priorChannel?: string | null) {
  const team = payload.team
  const arm = team?.pilot?.[key]
  const director = team?.records["director:" + key] as Take | undefined
  const choice = arm?.arm === "pair" ? director?.selection : undefined
  const held = payload.heldConcepts?.find(h => h.key === key)
  const slot = team?.slots.find(s => s.key === key)
  const direction = payload.creative?.directions.find(d => d.key === key)
  const commission = direction?.commission
  const brief = Object.entries(team?.records ?? {}).find(([name, jobs]) =>
    name.startsWith("brief:") && Object.hasOwn(jobs, key))?.[1] as Record<string, Assignment> | undefined
  const index = payload.outline?.posts.findIndex(p => p.creativeDirectionKey === key) ?? -1
  const post = index >= 0 ? "p" + (index + 1) : null
  const outline = payload.outline?.posts[index]
  const channel = allowed(slot?.channel ?? commission?.channel ?? held?.channel ?? priorChannel ??
    (direction?.platforms.length === 1 ? direction.platforms[0] : undefined) ??
    (outline?.channels.length === 1 ? outline.channels[0]?.channel : undefined), channels)
  const published = !!post && !!channel && outline?.channels.some(c => c.channel === channel)
    && confirmed?.some(item => item.postKey === post && item.channel === channel)
  const copy = !!post && !!payload.copies[post]
  const repaired = !!post && !!(payload.repairDrafts?.[post] || payload.repairFeedback?.[post])
  const hold = allowed(held?.reason, ["neither", "correction"] as const)
    ?? (!team?.complete && choice?.choice === "neither" ? "neither" : null)
  const state = hold ? "held" : copy ? "drafted" : post ? "scheduled"
    : (!team || team.complete) && step !== "outline" && payload.outline ? "omitted" : "pending"
  return {
    arm: arm?.arm ?? "baseline" as const, channel,
    format: allowed(outline?.format, ["text", "image", "carousel", "story", "reel"] as const),
    publication: published ? "published" : "unknown",
    state, hold, everHeld: !!hold || !!team?.previousPairs?.[key]?.length || !!team?.previousRepairs?.[key]?.length,
    firstChoice: allowed(team?.previousPairs?.[key]?.[0]?.director.selection?.choice ?? choice?.choice, choices),
    choice: allowed(choice?.choice, choices),
    selected: allowed(choice?.selected, ["A", "B"] as const),
    authorA: arm?.arm === "pair" ? allowed(arm.first, ["observer", "associator"] as const) : null,
    signalSpecified: !!(brief?.[key]?.signal || commission?.signal),
    conceptRepairRecorded: !!team?.records["repair:" + key] || !!team?.previousRepairs?.[key]?.length,
    postRepairRecorded: repaired ? true : copy && step === "ready" && !!payload.review ? false : null,
    // Approval is attached to a batch containing this specific post. Absence
    // of this record is never counted as a rejection or preference for B.
    batchApproval: approved && copy && !hold ? "approved" : "unknown",
    clientPreference: null, observedSignal: null,
  }
}

export function summarizePilot(snapshots: Snapshot[]) {
  const brands = new Map<string, number>()
  const units = new Map<string, ReturnType<typeof observe> & {
    brand: number; week: string; unit: number; everBatchApproved: boolean; everPublished: boolean
  }>()
  for (const row of [...snapshots].sort((a, b) => a.version - b.version)) {
    const { team, creative } = row.payload
    const teamId = team?.id ?? creative?.id
    if (!teamId || !weeks.includes(row.week) || (!team?.pilot && creative?.mode !== "directed")) continue
    const keys = team?.pilot ? Object.keys(team.pilot) : [
      ...(team?.slots ?? []).map(s => s.key), ...(creative?.directions ?? []).map(d => d.key),
      ...Object.keys(team?.records ?? {}).filter(id => id.startsWith("director:")).map(id => id.slice(9)),
    ]
    for (const key of new Set(keys)) {
      if (team?.pilot && !allowed(team.pilot[key]?.arm, arms)) continue
      const id = JSON.stringify([row.brand, row.week, teamId, key])
      const prior = units.get(id)
      if (!team?.pilot && prior && prior.arm !== "baseline") continue
      const current = observe(row, key, prior?.channel)
      if (!brands.has(row.brand)) brands.set(row.brand, brands.size + 1)
      // Cadence changes can renumber p1/p2, remove a post or keep only new slots.
      // Keep the newest disposition, and retain events across earlier versions.
      units.set(id, {
        ...current, brand: brands.get(row.brand)!, week: row.week, unit: prior?.unit ?? units.size + 1,
        channel: current.channel ?? prior?.channel ?? null,
        everHeld: current.everHeld || !!prior?.everHeld,
        everBatchApproved: current.batchApproval === "approved" || !!prior?.everBatchApproved,
        everPublished: current.publication === "published" || !!prior?.everPublished,
        postRepairRecorded: prior?.postRepairRecorded || current.postRepairRecorded,
      })
    }
  }
  const rows = [...units.values()]
  const groups = [...channels, null].flatMap(channel => [...arms, "baseline" as const].map(arm => {
    const group = rows.filter(row => row.channel === channel && row.arm === arm)
    const count = (predicate: (item: typeof group[number]) => boolean) => group.filter(predicate).length
    return {
      channel, arm, assigned: arm === "baseline" ? 0 : group.length, units: group.length,
      pending: count(r => r.state === "pending"), omitted: count(r => r.state === "omitted"),
      held: count(r => r.state === "held"), everHeld: count(r => r.everHeld),
      scheduled: count(r => r.state === "scheduled"), drafted: count(r => r.state === "drafted"),
      conceptRepairs: count(r => r.conceptRepairRecorded), postRepairs: count(r => r.postRepairRecorded === true),
      postRepairUnknown: count(r => r.postRepairRecorded === null),
      batchApproved: count(r => r.batchApproval === "approved"), approvalUnknown: count(r => r.batchApproval === "unknown"),
      published: count(r => r.publication === "published"), publicationUnknown: count(r => r.publication === "unknown"),
      everPublished: count(r => r.everPublished),
      firstChoices: arm === "pair" ? {
        A: count(r => r.firstChoice === "A"), B: count(r => r.firstChoice === "B"),
        both: count(r => r.firstChoice === "both"), neither: count(r => r.firstChoice === "neither"),
        unknown: count(r => r.firstChoice === null),
      } : null,
    }
  })).filter(group => group.channel !== null || group.units)
  const pilot = rows.filter(r => r.arm !== "baseline")
  const baseline = rows.filter(r => r.arm === "baseline")
  return { weeks, assigned: pilot.length, groups: groups.filter(g => g.arm !== "baseline"), units: pilot,
    baseline: { observed: baseline.length, groups: groups.filter(g => g.arm === "baseline"), units: baseline } }
}

export function ownerArgument(args: string[]) {
  const owner = args[1]?.trim()
  if (args.length !== 2 || args[0] !== "--owner" || !owner || owner.startsWith("-")) throw Error("Explicit owner required")
  return owner
}

type Read = (statement: string, parameters?: string[]) => Promise<{ rows: Snapshot[] }>
export async function readPilot(owner: string, read: Read) {
  await read("BEGIN READ ONLY")
  try {
    const result = await read(query, [owner, weeks[0]!, weeks.at(-1)!])
    return summarizePilot(result.rows)
  } finally { await read("ROLLBACK") }
}

async function main() {
  const owner = ownerArgument(process.argv.slice(2))
  const pool = createPostgresPool({ connectionString: process.env.DATABASE_URL ?? "", max: 1 })
  try {
    const client = await pool.connect()
    try {
      const report = await readPilot(owner, (statement, params) => client.query<Snapshot>(statement, params))
      process.stdout.write(JSON.stringify({ generatedAt: new Date().toISOString(), ...report }, null, 2) + "\n")
    } finally { client.release() }
  } finally { await pool.end() }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(() => {
    console.error("Pilot export failed. Check --owner <owner-id>, DATABASE_URL and read access.")
    process.exitCode = 1
  })
}
