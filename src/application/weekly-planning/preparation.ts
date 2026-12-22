import { createHash } from "node:crypto"
import { markedGenerated, needsClientOriginal, type VisualBrand } from "../../blueprints/social/weekly-planning/visual-source"
import { preparationDeadline, preparationTasks, type PreparationTask } from "../../blueprints/social/ideas/preparation"
import type { PlanningRun } from "../../blueprints/social/weekly-planning/model"
import type { PostsPayload, PostAsset } from "../../blueprints/social/weekly-planning/posts"

type Run = Pick<PlanningRun, "id" | "version" | "brandId" | "ownerId" | "week">
  & { payload?: PlanningRun["payload"]; visualBrand?: VisualBrand }
const validNote = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length >= 4 && value.length <= 600 && !value.includes("\0")

// JSONB may reorder object keys. Keep array order, including the order of frames.
function digest(snapshot: unknown) {
  const json = JSON.stringify(snapshot, (_, value) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value)
  return createHash("sha256").update(json).digest("hex")
}

export function preparationView(run: Run, payload: PostsPayload, assets: readonly PostAsset[], at = new Date().toISOString()) {
  const { id, version, week, brandId, ownerId } = run
  // Hash the reviewed deadline exactly as before. Dispatch rechecks the same
  // receipt with a minimal run snapshot, without scheduling metadata.
  const tasks = preparationTasks(payload, week, brandId, at)
  // Every visual execution needs its own receipt, including legacy plans,
  // direct posts without an idea bank, and retained cross-channel versions.
  const brand = run.visualBrand ?? run.payload?.basis?.payload?.understanding
  payload.outline?.posts.forEach((post, i) => {
    if (!needsClientOriginal(post, brand)) return
    const key = "p" + (i + 1)
    const day = new Date(week + "T00:00:00Z")
    day.setUTCDate(day.getUTCDate() + Math.max(0, post.dayOffset - 1))
    const task: PreparationTask = {
      id: key + "-original", postKeys: [key], ideaIds: [], owner: "production",
      deadline: day.toISOString().slice(0, 10), invalid: false,
      action: "მიუთითეთ ბრენდის ნამდვილი მასალა და გამოყენების უფლების საფუძველი. დაადასტურეთ, რომ მთავარი გამოსახულება სწორედ ამ ნამუშევარს ან პროდუქტს აჩვენებს, ავტორობა მკაფიოა, საჭირო დეტალი პოსტშივე ჩანს და მასშტაბი სწორია. კიდეებზე შეამოწმეთ ზოლები. დასაშვებია მხოლოდ შეთანხმებული ჭრა და პროპორციული შემცირება. დარჩენილი სივრცე ფონით შეავსეთ. AI მხოლოდ დამხმარე გაფორმებისთვის გამოიყენეთ.",
      fallback: "დაველოდოთ ნებადართულ ორიგინალს. გამოგონილი ნამუშევრით ან პროდუქტით არ ჩავანაცვლოთ.",
    }
    tasks.push(task)
  })
  return tasks.map(task => {
    const posts = task.postKeys.map(key => ({
      outline: payload.outline!.posts[Number(key.slice(1)) - 1]!,
      copy: payload.copies[key],
      media: assets.filter(a => a.postKey === key).sort((a, b) => a.slot - b.slot).map(a => [a.slot, a.id]),
    }))
    const sources = payload.ideaBank?.filter(row => task.ideaIds.includes(row.id))
    const revision = digest({ id, version, week, brandId, ownerId, task, sources, posts })
    const saved = payload.preparationEvidence?.[task.id]
    const original = task.id.endsWith("-original")
    const needsMedia = task.owner === "production" && (
      posts.some(({ outline, media }) => ["image", "carousel", "story"].includes(outline.format)
        && (!outline.visual.frames.length || media.length !== outline.visual.frames.length
          || outline.visual.frames.some((_, slot) => media[slot]?.[0] !== slot)))
      || (original && assets.some(a => task.postKeys.includes(a.postKey) && markedGenerated(a)))
    )
    const answer = !task.invalid && !needsMedia && posts.every(p => p.copy) && saved?.by === ownerId && saved.revision === revision
      && Date.parse(saved.at) <= Date.parse(at) && validNote(saved.text) ? saved.text : null
    // Shared checks always refer to placements on the same day.
    const deadline = preparationDeadline(task.deadline, week, posts[0]!.outline.dayOffset, run.payload?.plannedOn)
    return { ...task, deadline, revision, answer, needsMedia }
  })
}

/** The caller holds the batch lock. A receipt is private to this execution, never a new brand fact. */
export function recordPreparation(run: Run, payload: PostsPayload, assets: readonly PostAsset[],
  revision: string, text: string | null, at = new Date().toISOString()) {
  const task = preparationView(run, payload, assets, at).find(t => t.revision === revision)
  if (!task || task.invalid || task.needsMedia || task.postKeys.some(key => !payload.copies[key])) return null
  const evidence = { ...payload.preparationEvidence }
  if (text === null && task.answer) delete evidence[task.id]
  else if (validNote(text) && !task.answer) evidence[task.id] = { text: text.trim(), by: run.ownerId, at, revision }
  else return null
  return evidence
}

export function requirePostPreparation(run: Run, payload: PostsPayload, assets: readonly PostAsset[], postKey: string) {
  if (preparationView(run, payload, assets).some(t => t.postKeys.includes(postKey) && !t.answer))
    throw new Error("გამოქვეყნებამდე კონტენტის გვერდზე გადაამოწმეთ ამ პოსტის მოსამზადებელი პირობები.")
}
