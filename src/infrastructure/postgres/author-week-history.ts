import type { Pool } from "pg"
import { shift } from "../../application/analytics/brand-overview"
import { isWeek, shiftWeek } from "../../application/dashboard/model"
import { authorScenes } from "../../blueprints/social/weekly-planning/author-scenes"
import { movieTiming, type MovieSegment } from "../../blueprints/social/weekly-planning/movie-timing"
import { weeklyPostIndex } from "../../blueprints/social/weekly-planning/post-key"
import type { PostChannel, PostFormat, PostsPayload, PostVariant } from "../../blueprints/social/weekly-planning/posts"
import { isVideoFormat } from "../../blueprints/social/weekly-planning/production"
import { isSocialChannel } from "../../core/domain/operating-policy"

export type AuthorWeekHistoryPost = {
  plannedDate: string
  channel: PostChannel
  format: PostFormat
  caption: string
  slides: PostVariant["frames"]
  script: string
  onScreenText: string[]
  visualPlan: { description: string; frames: string[] }
  sound: string | null
  segments: MovieSegment[]
  copyStatus: "approved" | "studio_final" | "reviewed_draft"
  publication: "published" | "unknown"
  publishedDate: string | null
}

type Snapshot = {
  payload: PostsPayload
  approved: boolean
  finished: boolean
  moves: { postKey: string; to: string }[] | null
  confirmed: { postKey: string; channel: PostChannel; date: string }[] | null
}

// One statement selects a single version for every channel. A plan approval
// by itself says nothing about its copies. A studio order can move a date,
// but neither the order nor a schedule proves delivery.
const query = `SELECT p.payload,
    (p.approved_at IS NOT NULL AND p.approved_by_user_id=r.owner_user_id) IS TRUE AS approved,
    (studio.state='done') IS TRUE AS finished, studio.moves,
    (SELECT jsonb_agg(jsonb_build_object('postKey',i.post_key,'channel',s.channel,
        'date',to_char(coalesce(result.published_at,c.published_at) AT TIME ZONE 'Asia/Tbilisi','YYYY-MM-DD'))
        ORDER BY coalesce(result.published_at,c.published_at))
      FROM social_publication_inputs i
      JOIN social_content_schedules s ON s.publication_input_id=i.id AND s.brand_id=i.brand_id AND s.channel=i.channel
      JOIN social_publish_attempts a ON a.schedule_id=s.id AND a.publishing_account_id=s.publishing_account_id
        AND a.channel=s.channel AND a.draft_id=i.draft_id AND a.draft_version=i.draft_version
      JOIN social_publish_results result ON result.attempt_id=a.id
      LEFT JOIN social_publish_reconciliations c ON c.attempt_id=a.id AND c.unknown_result_id=result.id
        AND c.status='publicationFound' AND c.channel=a.channel AND c.publishing_account_id=a.publishing_account_id
      WHERE i.brand_id=r.brand_id AND i.source_weekly_run_id=r.id
        AND (result.status='published' OR (result.status='unknownOutcome' AND c.status='publicationFound'))
        AND (coalesce(result.published_at,c.published_at) AT TIME ZONE 'Asia/Tbilisi')::date
          BETWEEN r.week_start AND r.week_start+6) AS confirmed
  FROM weekly_planning_runs r
  JOIN brands b ON b.id=r.brand_id
  JOIN workspaces w ON w.id=b.workspace_id AND w.owner_user_id=r.owner_user_id
  JOIN weekly_post_batches p ON p.run_id=r.id AND p.status='ready' AND p.step='ready'
  LEFT JOIN LATERAL (SELECT e.payload->>'state' AS state,e.payload#>'{estimate,moves}' AS moves
    FROM weekly_planning_events e WHERE e.run_id=r.id AND e.kind='studio-order'
      AND e.payload->>'workspace'=w.id::text ORDER BY e.id DESC LIMIT 1) studio ON true
  WHERE r.owner_user_id=$1 AND r.brand_id=$2 AND r.week_start=$3::date-7
    AND r.status IN ('approved','ready') AND r.step='ready'
    AND NOT (r.payload @> '{"review":{"concerns":[{"severity":"blocking"}]}}'::jsonb)
    AND NOT EXISTS (SELECT 1 FROM brand_discovery_events e JOIN brand_discovery_sessions d ON d.id=e.session_id
      WHERE d.brand_id=r.brand_id AND d.owner_user_id=r.owner_user_id AND e.kind='studio-fresh' AND e.created_at>r.created_at)
  ORDER BY approved DESC,finished DESC,r.version DESC LIMIT 1`

const lines = (value: unknown): string[] =>
  Array.isArray(value) && value.every(v => typeof v === "string") ? value : []

/** Historical creative context only. Even published words cannot establish
 * current facts, permission to reuse material, or a measured response. */
export async function readAuthorWeekHistory(
  pool: Pool, ownerId: string, brandId: string, week: string,
): Promise<AuthorWeekHistoryPost[]> {
  if (!isWeek(week)) throw Error("Invalid planning week")
  const { rows } = await pool.query<Snapshot>(query, [ownerId, brandId, week])
  const row = rows[0]
  if (!row) return []
  const { payload, approved, finished, moves, confirmed } = row
  const { outline, copies, review, editorial } = payload
  if (!Array.isArray(outline?.posts) || !Array.isArray(review?.issues) || payload.outlineOnly ||
      payload.studioPause || payload.pendingFactReview || payload.reviewProgress || payload.retainedReview) return []
  const blocked = new Set(review.issues.filter(i => i.severity === "blocking").map(i => i.postKey))
  if ([...blocked].some(key => !outline.posts[weeklyPostIndex(key)])) return []

  const start = shiftWeek(week, -1)
  const dates = Array.from({ length: 7 }, (_, i) => shift(start, i))
  const history: AuthorWeekHistoryPost[] = []
  for (const [index, post] of outline.posts.entries()) {
    const key = "p" + (index + 1)
    const variants = copies?.[key]?.variants
    if (!post || blocked.has(key) || !Array.isArray(variants) || !Array.isArray(post.channels) ||
        !Number.isInteger(post.dayOffset) || !dates[post.dayOffset] ||
        !["text","image","story","carousel","reel","video","video_story"].includes(post.format)) continue
    const plannedDate = moves?.find(move => move.postKey === key)?.to ?? dates[post.dayOffset]!
    if (!dates.includes(plannedDate)) continue
    const direction = post.creativeDirectionKey
    if (direction && payload.heldConcepts?.some(held => held.key === direction)) continue
    // Resolve compact schedule frames only while this post still matches
    // its original commission. A later visual correction takes precedence.
    const scenes = Array.isArray(post.visual?.frames) ? authorScenes(payload, post, brandId) : undefined
    const original = scenes && direction ? editorial?.selections?.[direction]?.original : undefined
    const visualPlan = {
      description: typeof post.visual?.description === "string" ? post.visual.description : "",
      frames: scenes ?? lines(post.visual?.frames),
    }
    const video = isVideoFormat(post.format)
    const cut = video ? editorial?.scripts?.[key] : undefined
    for (const variant of variants) {
      const channel = variant?.channel
      if (!isSocialChannel(channel) || !post.channels.some(c => c.channel === channel) ||
          variants.filter(v => v?.channel === channel).length !== 1 ||
          typeof variant.caption !== "string" || !Array.isArray(variant.frames ?? [])) continue
      // The copy can have been corrected after selection. Never recover
      // captions, slide text, or dialogue from the author's first proposal.
      const cards = variant.frames ?? []
      if (cards.some(s => typeof s?.heading !== "string" || typeof s.body !== "string")) continue
      const slides = cards.map(({ heading, body }) => ({ heading, body }))
      const script = typeof variant.script === "string" ? variant.script : ""
      const onScreenText = lines(variant.onScreenText)
      const timing = cut && cut.script === script && JSON.stringify(cut.onScreenText) === JSON.stringify(onScreenText)
        ? movieTiming(cut.segments, script) : null
      const publishedDate = confirmed?.find(c => c.postKey === key && c.channel === channel && dates.includes(c.date))?.date ?? null
      history.push({
        plannedDate, channel, format: post.format, caption: variant.caption, slides, script, onScreenText, visualPlan,
        sound: video && typeof original?.sound === "string" ? original.sound : null,
        segments: timing?.segments ?? [],
        copyStatus: approved ? "approved" : finished ? "studio_final" : "reviewed_draft",
        publication: publishedDate ? "published" : "unknown", publishedDate,
      })
    }
  }
  return history.sort((a, b) => a.plannedDate.localeCompare(b.plannedDate))
}
