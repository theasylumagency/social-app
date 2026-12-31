import { isIsoDateTime } from "../../core/domain/primitives"
import { publicBrandPages, type BrandDossier, type DiscoveryPayload } from "./brand-discovery/model"
import { comparable, copiedRemarks, normalizeExcerpt } from "./brand-discovery/validation"
import type { PlanningRun } from "./weekly-planning/model"
import type { SocialStrategy } from "./strategy/model"
import { brandMemoryIssues } from "./strategy/council"

export const sensitive = /[<>@\p{Cc}\p{Cf}]|[a-z][a-z0-9+.-]*:\/\/|www\.|\b(?:mailto|tel|data):|bearer\s+\S+|(?:token|api[_-]?key|password|secret|session|signature|პაროლი)\s*[=:]|\bsk-[\w-]{12,}|(?:\d[\s().+-]*){9}/iu

export { comparable, copiedRemarks }

export function prose(copied: string[]) {
  const privateText = new Set(copied)
  return (value: string, limit: number) => {
    const line = normalizeExcerpt(value)
    if (!line || line.length > limit || sensitive.test(line) || privateText.has(comparable(line))) return
    return line
  }
}

export function privateBrandText(raw: DiscoveryPayload, original?: BrandDossier) {
  const pages = publicBrandPages(raw)
  const publicKeys = new Set([...pages].map(s => s.key))
  return [raw.input.notes, ...(raw.ownerResponses ?? []).map(r => r.answer),
    ...raw.feedback.stances.map(s => s.note), ...raw.feedback.founderAudiences.map(s => s.notes),
    ...(raw.landscape?.entries ?? []).map(e => e.source === "founder" ? e.audience.notes : undefined),
    ...raw.evidence.filter(e => !publicKeys.has(e.sourceKey)).map(e => e.exactExcerpt),
    ...raw.sources.filter(s => !pages.has(s)).map(s => s.text || (original ?
      original.payload.sources.find(o => o.key === s.key && o.url === s.url && o.capturedAt === s.capturedAt)?.text : undefined))]
}

// Use the same projection with and without provider caching. A draft, a stale
// revision or one copied note invalidates the whole association, including its test.
export function approvedRecall(basis: BrandDossier, strategy: SocialStrategy | undefined,
  scope?: Pick<PlanningRun,"brandId" | "ownerId">) {
  const memory = strategy?.payload.proposal?.brandMemory
  const original = strategy?.payload.basis
  if (!memory || !original || !strategy || strategy.status !== "approved" ||
      (scope && (strategy.brandId !== scope.brandId || strategy.ownerId !== scope.ownerId)) ||
      !strategy.payload.approvedAt || !isIsoDateTime(strategy.payload.approvedAt) ||
      !Number.isSafeInteger(strategy.revision) || strategy.revision < 1 ||
      !basis.sessionId || !isIsoDateTime(basis.confirmedAt) || basis.revision < 1 ||
      original.sessionId !== basis.sessionId || original.revision !== basis.revision ||
      original.confirmedAt !== basis.confirmedAt) return
  const { audience, moment, desiredFeeling, reason, voice, test, reconsiderIf } = memory
  const selection = { audience, moment, desiredFeeling, reason, voice, test, reconsiderIf }
  const fields = Object.values(selection)
  if (fields.some(v => typeof v !== "string" || !v.trim() || sensitive.test(v)) ||
      brandMemoryIssues(selection, []).length) return
  const { comment, conversation, council } = strategy.payload
  const notes = [...privateBrandText(basis.payload, original), comment,
    ...(conversation ?? []).map(t => t.question), ...(council?.clarification?.notes ?? []).map(n => n.statement)]
  if (copiedRemarks(notes, fields).length) return
  return { use: "intended_feeling_only" as const, ...selection }
}

export function draftingRecall(run: PlanningRun) {
  const brandMemory = approvedRecall(run.payload.basis, run.payload.socialStrategy, run)
  return brandMemory ? { brandMemory } : {}
}
