import { readAuthorWeekHistory } from "../infrastructure/postgres/author-week-history"
import { researchDesk } from "../infrastructure/postgres/audience-research"
import { metaPostChoices, postInquiry } from "../blueprints/social/strategy/growth"
import { privateBrandText } from "../blueprints/social/shared-reference"
import { privateNoteIssues } from "../blueprints/social/weekly-planning/validation"
import { DEFAULT_ROLE_MODEL } from "../infrastructure/models/runtime-policy"
import { weeklyContext } from "../infrastructure/postgres/team-context-cache"
import { weeklyAssistantScope } from "../application/team/shared-assistant"
import { queueTeamRecheck, runWeeklyEditor } from "../infrastructure/postgres/weekly-editor-store"
import { advanceEditorial, advanceScreenplay, holdUnmetObligation } from "../application/weekly-planning/editorial"
import { priorEditorialIdeas } from "../infrastructure/postgres/weekly-posts-store"
import { productionForWeek } from "../infrastructure/postgres/weekly-video-store"
import { advanceTeam, finishTeam, pendingTeamTasks, startTeam } from "../application/weekly-planning/team"
import { claimSources } from "../application/weekly-planning/claim-sources"
import { reviewMaterialQuestions } from "../application/weekly-planning/material-questions"
import { reviewFinalQuestions } from "../application/weekly-planning/final-questions"
import { reviewOutlineFacts } from "../application/weekly-planning/outline-facts"
import { confirmedBasis, hydrateOutlineRun } from "../infrastructure/postgres/outline-sources"
import { auditOmissions, advanceAssessment, freshF1, nextWave, exploreF1 } from "../application/weekly-planning/f1"
import { advanceIdeaQueue, startIdeaQueue } from "../application/weekly-planning/idea-bank"
import { freeGrant, hasDraftSubscription as hasSubscription } from "../infrastructure/postgres/studio-access"
import { MODEL_STAGE_RESERVE_MS, OPERATOR_WORKER_BUDGET_MS, modelFailure, postStageModel, creativeTeamEnabled, creativeDirectorStyle, teamModel, creativeExplorationEnabled, creativeStageModel } from "../infrastructure/models/runtime-policy"
import type { Pool } from "pg"
import { advancePostSchedule, writePost, advancePostReview, postChannels } from "../application/weekly-planning/posts"
import { completeSituations, exploreCreativeDirections, exploreSituation, nextSituations, researchAudienceSituations } from "../application/weekly-planning/creative"
import { compileCreativeInput } from "../blueprints/social/creative/context"
import { createChannelPlan } from "../application/weekly-planning/channel-plan"
import { applyPostReview } from "../blueprints/social/weekly-planning/posts"
import { createTeamReasoner } from "../infrastructure/postgres/team-reasoner"
import { readPlanningRun, recordPlanningModelRun } from "../infrastructure/postgres/weekly-planning-store"
import { shortlistIdeas } from "../application/weekly-planning/shortlist"
import { creativeSituations, type SituationWork } from "../blueprints/social/creative/model"
import { saveTeamRecord, saveSituationIdeas, priorBank, claimWeeklyPosts, saveWeeklyPosts, savePostCopy, failWeeklyPosts, readWeeklyPosts, listPostAssets } from "../infrastructure/postgres/weekly-posts-store"

export async function runWeeklyPosts(pool: Pool, ownerId: string, id: string, budgetMs = OPERATOR_WORKER_BUDGET_MS) {
  const deadline = Date.now() + budgetMs
  while (Date.now() < deadline - MODEL_STAGE_RESERVE_MS) {
    if (!await hasSubscription(pool, ownerId)) return
    const grant=freeGrant()
    if (grant && (grant.id!==id || !creativeExplorationEnabled() || process.env.SOCIAL_F1_ENABLED==="false")) return
    const claim = await claimWeeklyPosts(pool, ownerId, id)
    if (!claim) return
    const channelPlan = claim.batch.payload.channelPlan
    const exploring = claim.batch.step === "outline" && !!channelPlan?.channels.some(c => c.count > 0) && claim.batch.payload.creative === undefined && creativeExplorationEnabled()
    const pilotReview = claim.batch.step === "review" && claim.batch.payload.team?.pilot
    const model = pilotReview ? process.env.OPENAI_POST_REVIEW_MODEL?.trim() || teamModel("director").model
      : exploring ? creativeStageModel("exploration") : postStageModel(claim.batch.step)
    try {
      const run = await readPlanningRun(pool, ownerId, id)
      if (!run) throw Error("Missing owned plan")
      const payload = structuredClone(claim.batch.payload)
      if (!grant && claim.batch.step === "outline" && (!payload.channelPlan || !run.payload.production ||
          payload.team?.complete || payload.creative !== undefined)) {
        const production = await productionForWeek(pool,ownerId,run.brandId,run.week)
        if (production) run.payload.production = production
      }
      const scope = grant ? undefined : weeklyAssistantScope(run.payload,async()=>(await confirmedBasis(pool,run)).payload)
      const teamContext = grant ? undefined : weeklyContext(pool,run)
      const forRole = (options:Parameters<typeof createTeamReasoner>[3]) =>
        createTeamReasoner(pool, ownerId, r=>recordPlanningModelRun(pool,id,r),{...options,teamContext},scope)
      const reason = forRole({ model, reasoningEffort: "low" })
      let step = claim.batch.step
      if (payload.f1 && !payload.f1.plannerAudit && !creativeExplorationEnabled()) {
        // An operator pause freezes incomplete F1 selection and audit as well
        // as discovery. Preserve locked choices for an explicit retry.
        await failWeeklyPosts(pool,id,claim.token)
        return
      }
      if ((step === "writing" || step === "review") && payload.f1 && !payload.f1.plannerAudit) {
        // The original schedule is already persisted. A failed explanation can
        // never cause a replacement plan, new shortlist, or duplicate writing.
        const planner = forRole({model:postStageModel("outline"),reasoningEffort:"low"})
        await auditOmissions(payload, "plannerAudit", {objective:run.payload.objective, focus:run.payload.focus}, planner)
        if (!await saveWeeklyPosts(pool, id, claim.token, payload, step)) throw Error("MODEL_LOST_LEASE")
        continue
      }
      if (grant && step!=="outline") {
        if (step!=="writing" || !payload.outline || Object.keys(payload.copies).length) throw Error("Unexpected free study phase")
        payload.outlineOnly = true
        await saveWeeklyPosts(pool,id,claim.token,payload,step)
        return
      }
      if (step === "outline") {
        if (payload.pendingFactReview) {
          if (grant || !payload.studioReview || payload.studioReviewed || !payload.outline?.posts.length ||
              !payload.creative?.mode || !payload.ideaBank?.length) throw Error("Unexpected outline review phase")
          await reviewOutlineFacts(await hydrateOutlineRun(pool, run), payload,
            forRole(teamModel("brief")))
          delete payload.pendingFactReview
          // The writing checkpoint sets studioPause. Only the owner can resume it.
          if (!await saveWeeklyPosts(pool, id, claim.token, payload, "writing")) throw Error("MODEL_LOST_LEASE")
          return
        }
        if (!payload.channelPlan) {
          const available = postChannels(run)
          if (payload.editorial && (grant || !creativeTeamEnabled())) throw Error("Editorial protocol paused")
          if (!grant && creativeTeamEnabled() && !payload.creative && !payload.team && !payload.f1 && !payload.situationWork &&
              available.length && Date.parse(run.payload.plannedOn) <= Date.parse(run.week) + 6 * 86400000) {
            const start=process.env.UNDA_REGULAR_FEED_MODEL==="author-week" && process.env.UNDA_AUTHOR_WEEK_BRAND_ID===run.brandId
            await advanceEditorial(run, payload, role => forRole(role==="author" ? {model:postStageModel("writing"),
              reasoningEffort:payload.editorial?.authorWeek?"medium":"low"} : teamModel(role==="director"?"director":"brief")),
              ()=>priorEditorialIdeas(pool,ownerId,run.brandId,id),
              // A clean replan deliberately has no priorWeeks. Never bypass that boundary.
              {start,readPrevious:async()=>run.payload.priorWeeks.some(row=>Date.parse(run.week)-Date.parse(row.week)===7*86400000)
                ? readAuthorWeekHistory(pool,ownerId,run.brandId,run.week) : []})
          } else payload.channelPlan = await createChannelPlan(run, reason, payload)
          if (!await saveWeeklyPosts(pool, id, claim.token, payload, "outline")) throw Error("MODEL_LOST_LEASE")
          continue
        }
        // A resumed batch keeps its protocol, even across a rollout. The free
        // study grant never authorises a new paid team or an expansion.
        const inTeam = payload.needsCommissions || (payload.team && !payload.team.complete)
        if (inTeam && (grant || !creativeExplorationEnabled())) {
          await failWeeklyPosts(pool, id, claim.token)
          return
        }
        if (inTeam || (exploring && !grant && !payload.situationWork && !payload.f1 && creativeTeamEnabled())) {
          if (!payload.audienceResearch && !payload.creative && !payload.team?.channelAuthors) {
            payload.audienceResearch = await researchAudienceSituations(run.payload.basis, reason)
          } else if (!payload.team || payload.team.complete) {
            const input = payload.creative?.input ?? compileCreativeInput(
              run.payload.basis, postChannels(run, true), { week: run.week }, payload.audienceResearch!, run.payload.production)
            const pilot = process.env.UNDA_ACCESS_MODE === "closed-beta" && process.env.META_TRIAL_OWNER_ID === ownerId
            const style = pilot && !process.env.SOCIAL_CREATIVE_DIRECTOR_STYLE ? "curious" : creativeDirectorStyle()
            const compare = pilot && run.week >= "2026-12-21" && run.week <= "2027-01-11"
              && run.payload.plannedOn >= "2026-12-26" && run.payload.plannedOn < "2027-01-12"
            payload.team = startTeam(input, payload, style, compare ? run : undefined)
          } else {
            const rules = payload.operatingRules ?? run.payload.operatingRules
            const checking = pendingTeamTasks(payload.team).slice(0, 3).some(t => t.stage === "check" || t.stage === "recheck")
            const sources = checking
              ? claimSources(await hydrateOutlineRun(pool, run), new Date().toISOString()).map(({ref, excerpt}) => ({ref, excerpt}))
              : []
            const done = await advanceTeam(payload.team, {
              brandId: run.brandId, week: run.week, objective: run.payload.objective,
              ...(sources.length ? { sources } : {}),
              ...(run.payload.production ? { production:run.payload.production } : {}),
              directions: run.payload.directions, ...(rules ? { operatingRules: rules } : {}),
            }, stage => forRole(teamModel(stage)),
            (key, value) => saveTeamRecord(pool, id, claim.token, key, value),
            payload.outline?.posts.map(post => post.brief.job))
            // Finish the usable commissions together. No rejected concept enters the planner.
            if (done) finishTeam(payload.team, payload, true)
          }
          if (!await saveWeeklyPosts(pool, id, claim.token, payload, "outline")) throw Error("MODEL_LOST_LEASE")
          continue
        }
        if (exploring) {
          if (!payload.audienceResearch) {
            payload.audienceResearch = await researchAudienceSituations(run.payload.basis, reason)
          } else {
            const input = payload.situationWork?.input ?? compileCreativeInput(
              run.payload.basis, postChannels(run, true), { week: run.week }, payload.audienceResearch, run.payload.production)
            if (!creativeSituations(input).length) {
              // A brand with no defensible audience still gets one free exploration.
              payload.creative = await exploreCreativeDirections(input, reason)
            } else if (!payload.situationWork) {
              // Persist the shared snapshot before spending on its first situation.
              const f1 = process.env.SOCIAL_F1_ENABLED?.trim().toLowerCase() !== "false"
              payload.situationWork = { input, results: {}, ...(f1 ? {reflections:{}} : {}) }
            } else {
              const work: SituationWork = payload.situationWork
              const outcomes = await Promise.allSettled(nextWave(work).map(async index => {
                const ideas = work.reflections ? await exploreF1(work, index, reason) : await exploreSituation(work.input, index, reason)
                if (!await saveSituationIdeas(pool, id, claim.token, index, ideas)) throw Error("MODEL_LOST_LEASE")
                if (typeof ideas === "string") work.reflections![index] = ideas
                else work.results[index] = ideas
              }))
              const failure = outcomes.find(o => o.status === "rejected")
              if (failure?.status === "rejected") throw failure.reason
              if (!nextSituations(work).length) {
                payload.creative = completeSituations(work)
                if (work.reflections) payload.f1 = freshF1()
                delete payload.situationWork
              }
            }
          }
          // A durable checkpoint and a fresh claim before the next paid call: no lease/budget doubling.
          if (!await saveWeeklyPosts(pool, id, claim.token, payload, "outline")) throw Error("MODEL_LOST_LEASE")
          continue
        }
        if (!creativeExplorationEnabled() && payload.creative === undefined) {
          // A disabled worker must neither spend on a new wave nor discard completed siblings.
          if (payload.situationWork) {
            await failWeeklyPosts(pool, id, claim.token)
            return
          }
          payload.creative = null
        }
        if (payload.creative?.mode === "open" && !payload.ideaBank) {
          const ctx = {brandId:run.brandId,week:run.week,at:new Date().toISOString(),
            strategy:{objective:run.payload.objective,focus:run.payload.focus,profiles:run.payload.basis.payload.profiles,
              rules:run.payload.operatingRules,positioning:run.payload.basis.payload.understanding?.positioning}}
          if (!payload.ideaQueue) {
            if (payload.f1 && !await advanceAssessment(payload.f1, payload.creative, reason)) {
              if (!await saveWeeklyPosts(pool, id, claim.token, payload, "outline")) throw Error("MODEL_LOST_LEASE")
              continue
            }
            const {history,usedIds} = await priorBank(pool,ownerId,run.brandId,id)
            const candidates = startIdeaQueue(payload.creative, ctx, history, usedIds)
            const selection = await shortlistIdeas(candidates, payload.creative, ctx, payload.channelPlan, reason, payload.f1)
            payload.ideaQueue = selection.queue
            payload.ideaShortlist = selection.selected
            if (payload.f1) payload.f1.reserve = selection.reserve ?? []
            if (!await saveWeeklyPosts(pool, id, claim.token, payload, "outline")) throw Error("MODEL_LOST_LEASE")
            continue
          }
          if (payload.f1 && !payload.f1.strategyAudit) {
            await auditOmissions(payload,"strategyAudit",ctx.strategy,reason)
            if (!await saveWeeklyPosts(pool, id, claim.token, payload, "outline")) throw Error("MODEL_LOST_LEASE")
            continue
          }
          const reviewer = forRole({
            model:payload.ideaQueue.pending.length ? creativeStageModel("critic") : creativeStageModel("exploration"), reasoningEffort:"low"})
          if (await advanceIdeaQueue(payload.ideaQueue,payload.creative,ctx,reviewer)) {
            payload.ideaBank = payload.ideaQueue.reviewed
            delete payload.ideaQueue
          }
          if (!await saveWeeklyPosts(pool,id,claim.token,payload,"outline")) throw Error("MODEL_LOST_LEASE")
          continue
        }
        const schedule = await advancePostSchedule(run, reason, payload)
        if (!schedule) {
          if (!await saveWeeklyPosts(pool, id, claim.token, payload, step)) throw Error("MODEL_LOST_LEASE")
          continue
        }
        payload.outline = schedule
        delete payload.sequenceReview
        step = payload.outline.posts.length ? "writing" : "ready"
        if (step === "writing" && !grant && payload.studioReview && !payload.studioReviewed &&
            payload.creative?.mode && payload.ideaBank?.length) {
          // A review retry must reuse the saved schedule and claim a fresh lease.
          payload.pendingFactReview = true
          step = "outline"
        }
        if (grant && step==="writing" && (!payload.f1 || payload.f1.plannerAudit)) payload.outlineOnly=true
        if (step === "ready") payload.review = { summary: payload.heldConcepts?.length
          ? "ყველა ჩანაფიქრი გადადებულია. პოსტი არ მომზადებულა."
          : "ამ კვირაში პოსტები არ იგეგმება. თითოეული არხის მიზეზი გეგმაშია მითითებული.", issues: [] }
      }
      else if (step === "writing") {
        if (payload.editorial && await advanceScreenplay(run,payload,reason)) {
          if (!await saveWeeklyPosts(pool,id,claim.token,payload,step)) throw Error("MODEL_LOST_LEASE")
          continue
        }
        const pending = payload.outline!.posts.map((_, i) => `p${i + 1}`).filter((key) => !payload.copies[key]).slice(0, 3)
        const results = await Promise.allSettled(pending.map(async (key) => {
          const copy = await writePost(run, payload, key, reason)
          if (!await savePostCopy(pool, id, claim.token, key, copy)) throw Error("MODEL_LOST_LEASE")
        }))
        const failure = results.find((r) => r.status === "rejected")
        if (failure?.status === "rejected") throw failure.reason
        const latest = await readWeeklyPosts(pool, ownerId, id)
        payload.copies = latest!.payload.copies
        if (Object.keys(payload.copies).length === payload.outline!.posts.length) step = "review"
      } else if (step === "review") {
        const critic = payload.creative?.mode === "directed" ? undefined :
          forRole({ model: creativeStageModel("critic"), reasoningEffort: "low" })
        const review = await advancePostReview(run, payload, reason, critic)
        if (review) {
          step = applyPostReview(payload, review)
          // An unmet client obligation is not a writing defect. Keep the drafts
          // inspectable and block approval without a pointless paid rewrite.
          if (step==="ready") holdUnmetObligation(payload)
        }
        if (step === "ready") {
          delete payload.retainedReview
          if (!grant && payload.studioReview && !payload.finalQuestions) {
            try {
              await reviewFinalQuestions(run,payload,forRole({...teamModel("brief"),singleAttempt:true,requestTimeoutMs:45000}))
            } catch { console.warn("Final question review unavailable. Keeping original assignments.") }
          }
          if(!grant && payload.studioReview && payload.editorial?.authorWeek && !payload.editorial.authorWeek.materialQuestions){
            try {
              const assets=await listPostAssets(pool,ownerId,id)
              // Only already-drafted reader content crosses this review boundary.
              const editor=createTeamReasoner(pool,ownerId,r=>recordPlanningModelRun(pool,id,r),
                {...teamModel("brief"),singleAttempt:true,requestTimeoutMs:30000})
              await reviewMaterialQuestions(run,{...claim.batch,payload,status:"ready",step:"ready"},assets,editor)
            } catch { console.warn("Material question review unavailable. Production checks retained.") }
          }
        }
      }
      if (!await saveWeeklyPosts(pool, id, claim.token, payload, step)) throw Error("MODEL_LOST_LEASE")
      if (step === "ready" && !grant && payload.studioReview && payload.review?.issues.some(i=>i.severity==="blocking")) {
        // The first repair belongs to drafting. One further, version-bound
        // editorial assignment owns the remaining issues. Never fail the saved
        // week or issue a second assignment if a follow-up is interrupted.
        try {
          if (await queueTeamRecheck(pool,ownerId,id)) await runWeeklyEditor(pool,ownerId,id)
        } catch { console.error("Studio team follow-up interrupted. Drafts preserved.") }
      }
      // Drafts are already saved. One optional comparison across the week's
      // candidate posts, never one call per post or a condition of approval.
      if(step==="ready" && !grant && !payload.outlineOnly && run.payload.socialStrategy?.id &&
          !payload.review?.issues.some(i=>i.severity==="blocking")){
        try{
          const choices=metaPostChoices(payload.outline?.posts??[])
          if(choices.some(p=>p.boost.decision==="test" && p.boost.study)){
            const desk=await researchDesk(pool,ownerId,run.brandId,run.payload.socialStrategy.id)
            if(desk?.propose){
              const inquiry=await postInquiry(forRole({model:process.env.OPENAI_PLANNING_MODEL?.trim()||DEFAULT_ROLE_MODEL,
                reasoningEffort:"low",requestTimeoutMs:30000}),choices,run.payload.objective,run.week)
              const notes=privateBrandText(run.payload.basis.payload).filter((v):v is string=>!!v)
              if(inquiry && !privateNoteIssues(inquiry,notes).length){
                desk.propose(inquiry)
                await desk.save()
              }
            }
          }
        }catch{console.warn("Audience question unavailable. Drafts preserved.")}
      }
      if (step === "ready" || payload.outlineOnly) return
    } catch (error) {
      console.error("Weekly posts failed", { runId: id, step: claim.batch.step, model, ...modelFailure(error) })
      await failWeeklyPosts(pool, id, claim.token)
      return
    }
  }
}
