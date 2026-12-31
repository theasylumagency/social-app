import { createHash } from "node:crypto"
import { markedGenerated, needsClientOriginal, type VisualBrand } from "../../blueprints/social/weekly-planning/visual-source"
import { preparationDeadline, preparationTasks, reviewedAssignment, type PreparationTask } from "../../blueprints/social/ideas/preparation"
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

// Reproduce only the exact previous wording for a receipt signed before
// advisory copy was introduced. Never feed this text to the creative team.
// The full owner, revision, source, post and asset bindings remain in digest().
function previousReceiptAction(payload: PostsPayload, task: PreparationTask) {
  if (task.invalid || !/^p\d+-\d+$/.test(task.id)) return
  const row = payload.ideaBank?.find(r => r.id === task.ideaIds[0])
  const finding = row?.verdict.findings[Number(task.id.split("-")[1])-1]
  if (finding?.reason !== "unverified_claim") return
  const claim = row?.components.claims.find(c => c.id === finding.claimId)
  if (!claim || !row) return
  const facts = payload.outlineFacts
  if (facts && task.owner === "editor") {
    const matches = facts.version === 1 && Array.isArray(facts.decisions)
      ? facts.decisions.filter(d => d.key===row.key && d.ideaId===row.id && d.claimId===claim.id && d.text===claim.text) : []
    if (matches.length !== 1 || matches[0]?.advice !== undefined) return
    const old = matches[0]?.disposition === "internal" ? "დატოვეთ მხოლოდ შიდა მითითებად. ტექსტსა და ვიზუალში ფაქტად ნუ წარმოაჩენთ"
      : matches[0]?.disposition === "omit" ? "ამოიღეთ ტექსტიდან და ვიზუალიდან. ირიბადაც ნუ მიანიშნებთ"
      : "გადაამოწმეთ წყაროთი. დადასტურებამდე ტექსტსა და ვიზუალში ნუ გამოიყენებთ"
    return old + " — „" + claim.text + "“"
  }
  if (facts && task.owner !== "specialist") return
  const old = task.owner === "specialist" ? "სთხოვეთ შესაბამის სპეციალისტს მტკიცების წყაროთი გადამოწმება" : "გადაამოწმეთ წყაროთი"
  return old + " ან ამოიღეთ დაუდასტურებელი მტკიცება — „" + claim.text + "“"
}

// Match the specific persisted owner assignment, never a generic request, an
// asset, a specialist decision, or a delegated approval. For shared placements
// only a single unambiguous underlying claim can be reconciled.
const reserved = /ნებართვ|უფლებ|თანხმობ|ლიცენზი|დამტკიცებ|პერსონალურ|კონფიდენციალ|გარანტი|უსაფრთხ|მარაგ|ფასდაკლებ|სერტიფი|მიწოდებ|(?<!\p{L})ფას(?:ი|ად|ებ)|[%₾$€]|\b(?:rights?|licen[cs]e|consent|approval|permission|privacy|guarantee|stock|delivery|price|warranty|safety|legal)\b/iu
export function finalQuestionClaim(payload: PostsPayload, task: PreparationTask) {
  if (!payload.studioReview || payload.studioPause || payload.outlineOnly || !payload.review ||
      task.invalid || task.owner !== "brand" || task.ideaIds.length !== 1 || !task.postKeys.length ||
      !/^p[1-9]\d*-[1-9]\d*$/.test(task.id) || !task.id.startsWith(task.postKeys[0]+"-")) return
  const rows=payload.ideaBank?.filter(r=>r.id===task.ideaIds[0])
  if (rows?.length!==1) return
  const row=rows[0]!
  const finding=row.verdict.findings[Number(task.id.split("-")[1])-1]
  if (finding?.reason!=="unverified_claim" || finding.component!=="claims" || !finding.claimId) return
  const claims=row.components.claims.filter(c=>c.id===finding.claimId)
  const claim=claims.length===1 ? claims[0] : undefined
  if (claim?.type!=="other" || claim.verification!=="unverified" || claim.evidence ||
      reserved.test(claim.text) || reserved.test(task.action)) return
  const assignment=reviewedAssignment(payload,row,finding)
  if (assignment?.owner!=="brand" || assignment.action!==task.action) return
  if (task.postKeys.some(key=>{
    const post=payload.outline?.posts[Number(key.slice(1))-1]
    return !post || post.creativeDirectionKey!==row.key || !payload.copies[key]?.variants.length
  })) return
  return claim
}

// Production scripts live outside post.copy. Bind the final comparison to
// those too, without changing any receipt signed under an earlier release.
export function finalQuestionRevision(payload: PostsPayload, task: PreparationTask, revision: string) {
  const cuts=task.postKeys.map(key=>payload.editorial?.scripts?.[key] ?? null)
  return cuts.some(Boolean) ? digest({revision,cuts}) : revision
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
    const revisionFor = (item: PreparationTask) => digest({ id, version, week, brandId, ownerId, task:item, sources, posts })
    let revision = revisionFor(task)
    const saved = payload.preparationEvidence?.[task.id]
    if (saved?.by === ownerId && saved.revision !== revision) {
      const action = previousReceiptAction(payload,task)
      if (action && revisionFor({...task,action}) === saved.revision) revision = saved.revision
    }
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
    const comparison=payload.finalQuestions
    if (!answer && comparison?.version===1 && Array.isArray(comparison.decisions) && finalQuestionClaim(payload,task)) {
      const matches=comparison.decisions.filter(d=>d?.id===task.id)
      if (matches.length===1 && matches[0]?.disposition==="not_used" &&
          matches[0].revision===finalQuestionRevision(payload,task,revision))
        return { ...task, deadline, revision, answer, needsMedia, owner:"editor" as const,
          action:"საბოლოო მონახაზი ამ მტკიცებას არ ეყრდნობა. გამოქვეყნებამდე გადაამოწმეთ ტექსტი და მომზადებული მასალა." }
    }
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
