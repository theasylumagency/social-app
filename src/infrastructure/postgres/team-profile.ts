import type { Pool, PoolClient } from "pg"
import { directory, initialProfile, validProfile } from "../../application/team/directory"
import type { MemberId, Profile, TeamStore } from "../../application/team/directory"

// The worker supplies the authenticated owner and resolves the member from its own assignment.
export function teamStore(pool: Pool, owner: string): TeamStore {
  if (!owner || /[@\s]/u.test(owner)) throw new Error("Invalid team owner ID")

  // The retired review card supplies initial display values only when this
  // owner has never edited the editor card. Its history and revision sequence
  // remain intact. Reading it creates no new event or synthetic edit.
  async function profiles(db: Pool | PoolClient, member: MemberId | null) {
    const { rows } = await db.query<Profile & {member_id: MemberId | "review" | "business" | "brand"}>(`
      SELECT DISTINCT ON (member_id) member_id, name, skills, revision
      FROM public.unda_team_profile_events WHERE owner_user_id=$1 AND decision='edited'
        AND ($2::text IS NULL OR member_id=$2 OR ($2='editor' AND member_id='review'))
      ORDER BY member_id, revision DESC`, [owner, member])
    const cards = new Map<MemberId, Profile>()
    for (const {member_id, name, skills, revision} of rows) {
      // Retired roles keep their own history, never a successor's card.
      if (member_id === "business" || member_id === "brand") continue
      if (member_id === "review") {
        if (!cards.has("editor")) cards.set("editor", {name, skills, revision:0})
      } else if (Object.hasOwn(directory, member_id)) {
        cards.set(member_id, {name, skills, revision})
      }
    }
    for (const card of cards.values()) if (!validProfile(card)) throw new Error("Invalid team profile")
    return cards
  }

  async function current(db: Pool | PoolClient, member: MemberId): Promise<Profile> {
    if (!Object.hasOwn(directory, member)) throw new Error("Unknown team member")
    return (await profiles(db, member)).get(member) ?? initialProfile(member)
  }

  return {
    read: member => current(pool, member),
    list: () => profiles(pool, null),
    async finish(member, expectedRevision, run, decision, next) {
      const client = await pool.connect()
      try {
        await client.query("BEGIN ISOLATION LEVEL READ COMMITTED")
        // Serialize even first edits, when there is no profile row to lock.
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`unda-team:${owner}:${member}`])
        const before = await current(client, member)
        let result: typeof decision | "conflict" = decision
        if (expectedRevision !== before.revision) result = "conflict"
        else if (decision === "edited") {
          if (!next || !validProfile(next)) result = "rejected"
          else if (next.name === before.name && next.skills === before.skills) result = "unchanged"
        }
        const edit = result === "edited" ? next : undefined
        await client.query(`
          INSERT INTO public.unda_team_profile_events
            (run_id, owner_user_id, member_id, expected_revision, revision, decision,
             previous_name, previous_skills, name, skills)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
          ON CONFLICT (run_id) DO NOTHING`,
          [run, owner, member, expectedRevision, before.revision + (edit ? 1 : 0), result,
            edit ? before.name : null, edit ? before.skills : null, edit?.name ?? null, edit?.skills ?? null])
        await client.query("COMMIT")
      } catch (error) {
        await client.query("ROLLBACK")
        throw error
      } finally {
        client.release()
      }
    },
  }
}
