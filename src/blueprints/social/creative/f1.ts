/** Internal editorial record only. Scores are opinions and never authorise
 * production, purchase claims, publication or spend. */
export type Pitch = { anchor: string; idea: string; series: string | null }
export type Score = {
  key: string
  human: number
  commercial: number
  anchor: string | null
  strength: number
  series: string | null
}
export type Vote = { key: string; reason: string }
export type Omission = Vote & { preferred: string | null; action: "defer" | "close"; revisit: string | null }
export type F1State = {
  scores: Score[]
  reader: Vote[]
  owner: Vote[]
  joint?: string[]
  reserve?: (Vote & { trigger: string })[]
  strategyAudit?: Omission[]
  plannerAudit?: Omission[]
  pendingAudit?: Omission[]
}
