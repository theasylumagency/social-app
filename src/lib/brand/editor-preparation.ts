import type { PlanningRun, PreparationItem } from "../../blueprints/social/weekly-planning/model"
import type { PostOutline, PostsBatch } from "../../blueprints/social/weekly-planning/posts"
import { reviewedAssignment } from "../../blueprints/social/ideas/preparation"
import { SOCIAL_CHANNEL_NAMES } from "../../core/domain/operating-policy"
import { isVideoFormat } from "../../blueprints/social/weekly-planning/production"

import { illustrationEligible, puzzleProposal } from "../../application/weekly-planning/editor-dialogue"
import type { EditorRequest as Request } from "./weekly-editor"
type Preparation = { requests: Request[]; internalCount: number }

// Use a closed vocabulary. Production notes can contain internal instructions,
// source paths, third-party information, or private client correspondence.
function originalRequest(posts: PostOutline[], missing: boolean, illustration: boolean, batch: PostsBatch) {
  const rights = "შეგიძლია დაგვიდასტურო, რომ ამ მასალის გამოყენების უფლება გვაქვს?"
  if (posts.every(p => isVideoFormat(p.format)))
    return "ამ ჩანაფიქრისთვის ორიგინალი ვიდეო გვჭირდება. თუ უკვე გაქვს, გაგვიზიარე. " + rights
  if (!missing) return "გთხოვ, გადახედე შერჩეულ მასალას. " + rights
  if (posts.some(post=>puzzleProposal(post,batch.payload))) {
    if (illustration && posts.every(post=>puzzleProposal(post,batch.payload)))
      return "თავსატეხისთვის ილუსტრაცია გვჭირდება. ახალი ნახატის ვარიანტი შემოგთავაზოთ? თუ უკვე გაქვს ნახატი, ატვირთე და დაგვიდასტურე მისი გამოყენების უფლება."
    return "ამ ჩანაფიქრისთვის ორიგინალი მასალა გვჭირდება. თუ გაქვს, ატვირთე და დაგვიდასტურე მისი გამოყენების უფლება."
  }
  const brief = posts.flatMap(p => [p.visual.description, ...p.visual.frames]).join(" ")
  const details = [
    /საერთო (?:ხედ|ფოტ)|მთლიან(?:ი|ად)|full view|wide shot/iu.test(brief) && "საერთო ხედი",
    /ფირფიტ|nameplate|model plate/iu.test(brief) && "მოდელის ფირფიტა ახლოდან",
    /შეერთების|სამაგრის|coupling|hitch/iu.test(brief) && "შეერთების ადგილი ახლოდან",
  ].filter((d): d is string => !!d)
  const what = details.length > 1
    ? "ერთი და იმავე მოწყობილობის ფოტოები გვჭირდება — " + details.slice(0, -1).join(", ") + " და " + details.at(-1)
    : details.length ? "ფოტოზე გვჭირდება " + details[0] : "ამ ჩანაფიქრისთვის ბრენდის ორიგინალი მასალა გვჭირდება"
  return what + ". თუ გაქვს, ატვირთე და დაგვიდასტურე გამოყენების უფლება. თუ არ გაქვს, სხვა გზას შემოგთავაზებთ."
}

function brandRequest(t: PreparationItem, batch: PostsBatch, run: PlanningRun) {
  const first = t.postKeys[0]!
  if (!t.id.startsWith(first+"-")) return
  const key = batch.payload.outline?.posts[Number(first.slice(1))-1]?.creativeDirectionKey
  const row = batch.payload.ideaBank?.find(r => r.brandId === run.brandId && r.key === key && t.ideaIds.includes(r.id))
  // The order is fixed by preparationTasks. Neither the raw finding nor the
  // unverified statement should be presented as an established business fact.
  const i = Number(t.id.split("-").at(-1)) - 1
  const finding = row?.verdict.findings[i]
  if (!row || !finding) return
  const claim = row.components.claims.find(c => c.id === finding.claimId)
  if (finding.reason === "unverified_claim" && batch.payload.outlineFacts) {
    const reviewed = reviewedAssignment(batch.payload,row,finding)
    return reviewed?.owner === "brand" && reviewed.action === t.action ? reviewed.action : undefined
  }
  // Older plans can still ask a specific business question. Unknown checks
  // remain with the team rather than asking the owner for unspecified proof.
  switch (claim?.type ?? finding.reason) {
    case "stock": return "არის ეს პროდუქტი მარაგში? გვინდა, მყიდველს მხოლოდ ხელმისაწვდომი პროდუქტი შევთავაზოთ."
    case "price": return "რა ფასი მოქმედებს და რა ვადით? გვინდა, პოსტში მიმდინარე შეთავაზება ზუსტად აღვწეროთ."
    case "delivery": return "სად, რა ვადაში და რა პირობებით შეგიძლიათ მიწოდება? მყიდველს შეკვეთამდე ზუსტი პირობები უნდა ვუთხრათ."
    case "warranty": return "რა ვადით და რა პირობებით ვრცელდება გარანტია ამ პროდუქტზე? გვინდა, მყიდველმა იცოდეს, რას ფარავს გარანტია."
    case "budget": return "ამ ჩანაფიქრისთვის რა ბიუჯეტი გაქვს გათვალისწინებული? ამაზეა დამოკიდებული, როგორ მოვამზადებთ მასალას."
    case "client_approval": return "ეთანხმები ამ ჩანაფიქრს თუ რაიმეს შეცვლა გინდა? მომზადების გაგრძელებამდე შენი თანხმობა გვჭირდება."
  }
}

/**
 * A question for the owner is not an evidence receipt. Keep the individual
 * checks for every placement intact even when one answer can help two teams.
 */
export function editorPreparation(tasks: readonly PreparationItem[], posts: PostsBatch | null, run: PlanningRun): Preparation {
  const open = tasks.filter(t => !t.answer)
  if (!posts || posts.runId !== run.id || !posts.payload.outline) return {requests: [], internalCount: open.length}
  const { outline, editorial } = posts.payload
  const byKey = new Map(outline.posts.map((post, i) => ["p" + (i + 1), post]))
  const requests = new Map<string, Request>()
  const originals = new Map<string, { postKeys: Set<string>; missing: boolean }>()
  let internalCount = 0
  for (const task of open) {
    const keys = task.postKeys
    if (task.invalid || !keys.length || keys.some(k => !byKey.has(k))) {
      internalCount++
      continue
    }
    if (task.owner === "production" && keys.length === 1 && task.id === keys[0] + "-original") {
      const key = keys[0]!
      const post = byKey.get(key)!
      const choice = editorial?.selections?.[post.creativeDirectionKey ?? ""]
      const id = choice?.sourceId && choice.share ? "source/" + choice.sourceId : key
      const group = originals.get(id) ?? { postKeys: new Set<string>(), missing: false }
      group.postKeys.add(key)
      group.missing ||= task.needsMedia
      originals.set(id, group)
    } else if (task.owner === "brand") {
      const text = brandRequest(task, posts, run)
      if (!text) {
        internalCount++
        continue
      }
      const id = JSON.stringify([text, keys.slice().sort()])
      requests.set(id, {text, postKeys: [...new Set(keys)]})
    } else internalCount++
  }
  for (const [id, group] of originals) {
    const postKeys = [...group.postKeys]
    const rows=postKeys.map(k=>byKey.get(k)!)
    const photo=group.missing && rows.every(p=>["image","carousel","story"].includes(p.format))
    const basis=run.payload?.basis?.payload
    // Only offer another visual approach when the task can stand on its own.
    // A separate editorial and factual review is required before any revision.
    const illustration=photo && !!basis && rows.every(p=>p.channels.length===1 && illustrationEligible(p,run,posts.payload))
    const revisions=postKeys.map(key=>open.find(t=>t.id===key+"-original")!.revision)
    const revision=revisions.join(".")
    const source=photo ? {photo:{id:revision,website:!!basis?.input?.website,illustration}} : {}
    const pilot=editorial?.authorWeek
    if(!pilot){
      requests.set(id,{text:originalRequest(rows,group.missing,illustration,posts),postKeys,...source})
      continue
    }
    // A production receipt and an owner's question have different lifetimes.
    // Keep the former (and all ways of resolving it) even when the editor is silent.
    const ready=posts.status==="ready" && posts.step==="ready" && !posts.approvedAt && posts.payload.studioReview &&
      !posts.payload.studioPause && !posts.payload.reviewProgress && !posts.payload.retainedReview &&
      posts.payload.review && !posts.payload.review.issues.some(i=>i.severity==="blocking" &&
        (postKeys.includes(i.postKey) || !byKey.has(i.postKey)))
    const matched=ready && photo && !illustration && Array.isArray(pilot.materialQuestions)
      ? pilot.materialQuestions.filter(d=>d?.revision===revision) : []
    const ask=matched.length===1 && matched[0]?.reason && matched[0]?.question ? matched[0] : undefined
    const text=ask ? ask.reason+" "+ask.question
      : illustration ? "ამ ჩანაფიქრისთვის ილუსტრაციის განხილვაც შეიძლება."
      : rows.every(p=>isVideoFormat(p.format)) ? "ამ ვერსიისთვის ნამდვილი ვიდეოა საჭირო. სხვა გადაწყვეტის განხილვაც შეიძლება."
      : !group.missing ? "მასალა შერჩეულია. გამოქვეყნებამდე მისი გამოყენების უფლება უნდა შემოწმდეს."
      : "ამ ვერსიისთვის გამოსახულების წყარო ჯერ შერჩეული არ არის."
    requests.set(id,{text,postKeys,teamMaterial:!ask,...source})
  }
  const scoped = [...requests.values()].map(({text, postKeys, photo, teamMaterial}) => {
    const rows = postKeys.map(key => byKey.get(key)!)
    const titles = [...new Set(rows.map(row => row.title))].map(title => "„" + title + "“")
    const channels = [...new Set(rows.flatMap(row => row.channels.map(c => SOCIAL_CHANNEL_NAMES[c.channel])))]
    return {text: channels.join(" / ") + " · " + titles.join(" და ") + "\n" + text, postKeys,...(photo?{photo}:{}),...(teamMaterial===undefined?{}:{teamMaterial})}
  })
  return {requests: scoped, internalCount}
}
