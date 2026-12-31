import { createHash } from "node:crypto"
import { catalogGuide, compileBrandKnowledge } from "../../blueprints/social/brand-discovery/knowledge"
import { planningDiscoveryPayload, publicBrandPages, type BrandDossier, type DiscoveryPayload } from "../../blueprints/social/brand-discovery/model"
import { normalizeExcerpt } from "../../blueprints/social/brand-discovery/validation"
import { NETWORKS, type ChannelStudy, type Network } from "../../blueprints/social/strategy/channel-study"
import type { SocialStrategy, SocialStrategyProposal } from "../../blueprints/social/strategy/model"
import type { PlanningRun } from "../../blueprints/social/weekly-planning/model"
import { isIsoDateTime } from "../../core/domain/primitives"
import type { JsonValue } from "../../core/domain/source"

export type ContextSource = {
  weekly?: PlanningRun | undefined
  basis: BrandDossier
  strategy?: SocialStrategy | undefined
  channels?: ChannelStudy | undefined
  active?: readonly string[] | undefined
}
export type ContextDocument = {
  kind: "brand" | "strategy" | "week" | "channel"
  channel?: Network
  data: JsonValue
  version: string
}
export type ContextPart = Pick<ContextDocument, "kind" | "channel"> & {
  /** Transient dependencies. Hash in the authenticated scope, never persist or send. */
  identity: unknown
  compile: () => ContextDocument | undefined
}

const schema = "context-v2"
const sensitive = /[<>@\p{Cc}\p{Cf}]|[a-z][a-z0-9+.-]*:\/\/|www\.|\b(?:mailto|tel|data):|bearer\s+\S+|(?:token|api[_-]?key|password|secret|session|signature|პაროლი)\s*[=:]|\bsk-[\w-]{12,}|(?:\d[\s().+-]*){9}/iu

function part(kind: ContextDocument["kind"], revision: unknown, dependencies: unknown,
  project: () => unknown, channel?: Network): ContextPart {
  const descriptor = { kind, ...(channel ? { channel } : {}) }
  return {
    ...descriptor,
    identity: [schema, kind, channel ?? null, revision, dependencies],
    compile() {
      const value = project()
      if (!value) return
      // Each projection constructs a new object in fixed field order. Materialize
      // plain JSON for a byte-stable round trip through optional legacy fields.
      const data: JsonValue = JSON.parse(JSON.stringify(value, (_, v: unknown) =>
        typeof v === "string" && sensitive.test(v) ? undefined : v))
      const version = createHash("sha256").update(JSON.stringify([schema, kind, channel, revision, data])).digest("hex")
      return { ...descriptor, version, data }
    },
  }
}

// When an owner remark is copied into otherwise shareable prose, omit the
// whole sentence. Cutting it in the middle could lose an essential qualifier.
const comparable = (value: string) => normalizeExcerpt(value).toLocaleLowerCase("ka").replace(/[.!?…]+$/u, "")
function copiedRemarks(remarks: readonly (string | undefined)[], fields: readonly string[]) {
  const notes = [...new Set(remarks.flatMap(value => value?.split(/\r?\n|(?<=[.!?…])\s+/u) ?? [])
    .map(comparable).filter(Boolean))]
  const lines = new Set(fields.map(comparable).filter(Boolean))
  return [...lines].filter(line => notes.some(note => note === line ||
    (note.length >= 8 && line.includes(note)) || (line.length >= 12 && note.includes(line))))
}

function prose(copied: string[]) {
  const privateText = new Set(copied)
  return (value: string, limit: number) => {
    const line = normalizeExcerpt(value)
    if (!line || line.length > limit || sensitive.test(line) || privateText.has(comparable(line))) return
    return line
  }
}

function brandProjection(p: DiscoveryPayload, copied: string[]) {
  const u = p.understanding
  if (!u || !copied.length) return compileBrandKnowledge(p)
  const hidden = new Set(copied)
  const keep = (value: string) => !hidden.has(comparable(value))
  // Filter before the compiler applies its limits. A hidden field must not
  // crowd out a later, independent observation or buyer assumption.
  const k = compileBrandKnowledge({
    ...p,
    understanding: {
      ...u,
      offers: u.offers.filter(o => keep(o.name)),
      distinctiveSignals: u.distinctiveSignals.filter(s => keep(s.statement)),
      audienceSignals: u.audienceSignals.filter(s => keep(s.statement)),
      constraints: u.constraints.filter(keep),
      voice: {
        ...u.voice, traits: u.voice.traits.filter(keep), principles: u.voice.principles.filter(keep),
        behaviors: (u.voice.behaviors ?? []).filter(b => keep(b.instruction)),
      },
      openQuestions: u.openQuestions.filter(q => keep(q.question) && keep(q.whyItMatters)),
      catalogOperations: (u.catalogOperations ?? []).filter(s => keep(s.statement)),
    },
    hypotheses: p.hypotheses.filter(h => keep(h.buyingSituation)).map(h => ({
      ...h, assumptions: h.assumptions.filter(keep),
    })),
  })
  if (!k) return
  return {
    ...k,
    interpretation: Object.fromEntries(Object.entries(k.interpretation).filter(([,v]) => v && keep(v))),
    catalog: { ...k.catalog, categories: k.catalog.categories.filter(keep) },
  }
}

type Direction = Pick<SocialStrategyProposal, "objective" | "horizon" | "plan" | "measurement">
function direction({objective, horizon, plan, measurement}: Direction, text: ReturnType<typeof prose>) {
  const lines = (values: string[], count: number) =>
    values.map(v => text(v, 240)).filter((v): v is string => !!v).slice(0, count)
  const goal = text(objective, 1200)
  const mustNotClaim = plan.mustNotClaim.slice(0, 8).map(v=>text(v,1200)).filter((v):v is string => !!v)
  // Do not summarize away a boundary on an approved recommendation.
  if (!goal || mustNotClaim.length !== plan.mustNotClaim.length) return
  return {
    use: "approved_direction_only", objective: goal, horizon: text(horizon, 180),
    audienceChange: text(plan.audienceChange, 400), barriers: lines(plan.barriers, 3),
    proofNeeds: lines(plan.proofNeeds, 3), contentRoles: lines(plan.contentRoles, 3),
    journey: text(plan.journey, 400), commercialBridge: text(plan.commercialBridge, 400), mustNotClaim,
    measurement: measurement.slice(0, 3).flatMap(m => {
      const signal = text(m.signal, 200), interpretation = text(m.interpretation, 240)
      return signal && interpretation && ["public", "connected", "downstream"].includes(m.level)
        ? [{ level: m.level, signal, interpretation }] : []
    }),
  }
}

/** Only after the worker verifies the owner, brand and current channel grants.
 * No prompt compilation or model calls on a hit. Do not retain these closures. */
export function contextParts({ basis, strategy, channels, active, weekly }: ContextSource): ContextPart[] {
  if (!basis?.sessionId || !Number.isSafeInteger(basis.revision) || basis.revision < 1 || !isIsoDateTime(basis.confirmedAt)) return []
  const raw = basis.payload
  if (!raw.understanding) return []
  // Workers use both raw dossiers and frozen snapshots. Normalize to the same
  // verified references. Reprocessing an already-redacted capture would erase
  // its style references, and copying the price ledger here is unnecessary.
  const p = raw.sources.some(s => s.text) ? planningDiscoveryPayload({ ...raw, prices: [] }) : raw
  const original = strategy?.payload.basis
  const sameBasis = original?.sessionId === basis.sessionId && original.revision === basis.revision &&
    original.confirmedAt === basis.confirmedAt
  // Compare against non-public text before any redaction. A weekly copy can
  // also recover private text for comparison from its matching approved basis.
  const pages = publicBrandPages(raw)
  const publicKeys = new Set([...pages].map(s => s.key))
  const ownerText = [p.input.notes, ...(p.ownerResponses ?? []).map(r => r.answer),
    ...p.feedback.stances.map(s => s.note), ...p.feedback.founderAudiences.map(s => s.notes),
    ...(p.landscape?.entries ?? []).map(e => e.source === "founder" ? e.audience.notes : undefined),
    ...p.evidence.filter(e => !publicKeys.has(e.sourceKey)).map(e => e.exactExcerpt),
    ...raw.sources.filter(s => !pages.has(s)).map(s => s.text || (sameBasis ?
      original.payload.sources.find(o => o.key === s.key && o.url === s.url && o.capturedAt === s.capturedAt)?.text : undefined))]
  const u = raw.understanding, catalog = catalogGuide(p)
  const copied = copiedRemarks(ownerText, [
    u.name, u.summary, u.businessModel, u.positioning, u.valueProposition,
    ...u.offers.map(o => o.name), ...u.distinctiveSignals.map(s => s.statement), ...u.audienceSignals.map(s => s.statement),
    ...u.constraints, ...u.voice.traits, ...u.voice.principles, ...(u.voice.behaviors ?? []).map(b => b.instruction),
    ...p.hypotheses.flatMap(h => [h.buyingSituation, ...h.assumptions]),
    ...u.openQuestions.flatMap(q => [q.question, q.whyItMatters]),
    ...catalog.categories, ...(u.catalogOperations ?? []).map(s => s.statement),
  ])
  const parts = [part("brand", [basis.sessionId, basis.revision, basis.confirmedAt], {
    input: p.input, sources: p.sources, evidence: p.evidence, understanding: p.understanding,
    ownerResponses: p.ownerResponses, hypotheses: p.hypotheses, stances: p.feedback.stances, catalog, copied,
  }, () => brandProjection(p, copied))]

  const approved = strategy?.payload
  if (sameBasis && strategy?.status === "approved" && approved?.proposal && approved.approvedAt &&
    isIsoDateTime(approved.approvedAt) && Number.isSafeInteger(strategy.revision) && strategy.revision > 0) {
    const { objective, horizon, plan, measurement } = approved.proposal
    const selected = { objective, horizon, plan, measurement }
    const remarks = copiedRemarks([...ownerText, approved.comment, ...(approved.conversation ?? []).map(t => t.question),
      ...(approved.council?.clarification?.notes ?? []).map(n => n.statement)], [
      objective, horizon, plan.audienceChange, ...plan.barriers, ...plan.proofNeeds, ...plan.contentRoles, plan.journey,
      plan.commercialBridge, ...plan.mustNotClaim, ...measurement.flatMap(m => [m.signal, m.interpretation]),
    ])
    parts.push(part("strategy", [strategy.id, strategy.revision, approved.approvedAt], [selected, remarks],
      () => direction(selected, prose(remarks))))
  }

  // A frozen plan may guide drafting before client approval. Share only the
  // weekly aim and its limits, without private priorities or sibling briefs.
  const plan = weekly?.payload.plan
  if (plan && weekly && (weekly.status === "ready" || weekly.status === "approved") &&
    plan.startsOn === weekly.week && plan.version === weekly.version && plan.brandId === weekly.brandId &&
    weekly.payload.basis.sessionId === basis.sessionId && weekly.payload.basis.revision === basis.revision &&
    weekly.payload.basis.confirmedAt === basis.confirmedAt && sameBasis && strategy?.status === "approved" &&
    weekly.payload.socialStrategy?.id === strategy.id && weekly.payload.socialStrategy.revision === strategy.revision) {
    const { objective, deliberateOmissions } = plan.objective
    const remarks = copiedRemarks([...ownerText, approved?.comment, weekly.payload.priority, weekly.payload.revisionNote,
      ...(weekly.payload.editorInstructions ?? [])], [objective,...deliberateOmissions])
    const text = prose(remarks)
    parts.push(part("week", [weekly.id, weekly.version, weekly.week, weekly.status, strategy.id, strategy.revision],
      [objective, deliberateOmissions, remarks], () => {
        const goal = text(objective, 1200)
        const limits = deliberateOmissions.map(value => text(value, 600))
        if (!goal || limits.some(v => !v)) return
        return { use: "drafting_only", week: weekly.week, status: weekly.status, objective: goal, deliberateOmissions: limits }
      }))
  }

  // An unfinished refresh supersedes any older ready report. The grant for the
  // whole study is checked by the worker, independently of per-channel reuse.
  const study = channels ?? (strategy ? sameBasis && strategy.payload.channelStudy : raw.paidResearch)
  if (!study || study.status !== "ready" || !study.key) return parts
  for (const channel of NETWORKS) {
    if (!study.active.includes(channel) || active && !active.includes(channel)) continue
    const rows = study.reports.filter(r => r.channel === channel)
    if (rows.length !== 1 || rows[0]?.connected !== true) continue
    const { summary, evidence, advice, unknown } = rows[0]
    const remarks = copiedRemarks(ownerText, [summary, evidence, advice, unknown])
    parts.push(part("channel", null, [summary, evidence, advice, unknown, remarks], () => {
      const text = prose(remarks)
      const overview = text(summary, 2000)
      if (!overview) return
      return { channel, connected: true, summary: overview, evidence: text(evidence, 2000),
        advice: text(advice, 2000), unknown: text(unknown, 2000) }
    }, channel))
  }
  return parts
}

export function contextDocuments(source: ContextSource): ContextDocument[] {
  return contextParts(source).flatMap(item => item.compile() ?? [])
}
