import type { Pool, PoolClient } from "pg"
import { initialProfile, validProfile } from "../../application/team/directory"
import type { MemberId, Profile, TeamStore } from "../../application/team/directory"

// The worker supplies the authenticated owner and resolves the member from its own assignment.
export function teamStore(pool: Pool, owner: string): TeamStore {
  if (!owner || /[@\s]/u.test(owner)) throw new Error("Invalid team owner ID")

  async function current(db: Pool | PoolClient, member: MemberId): Promise<Profile> {
    const { rows } = await db.query<Profile>(`
      SELECT name, skills, revision FROM public.unda_team_profile_events
      WHERE owner_user_id=$1 AND member_id=$2 AND decision='edited'
      ORDER BY revision DESC LIMIT 1`, [owner, member])
    const profile = rows[0] ?? initialProfile(member)
    if (!validProfile({ name: profile.name, skills: profile.skills })) throw new Error("Invalid team profile")
    return profile
  }

  return {
    read: member => current(pool, member),
    async list() {
      const { rows } = await pool.query<Profile & {member_id: MemberId}>(`
        SELECT DISTINCT ON (member_id) member_id, name, skills, revision
        FROM public.unda_team_profile_events WHERE owner_user_id=$1 AND decision='edited'
        ORDER BY member_id, revision DESC`, [owner])
      return new Map(rows.filter(validProfile).map(({member_id, ...p}) => [member_id, p]))
    },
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
