import { approvedRecall } from "../shared-reference"
import { attachLanguageEvidence, currentProposal, languageEvidence } from "../strategy/language"
import { modelWeeks, planningModes } from "../strategy/small-account"
import type { SocialStrategy, WeekEvidence } from "../strategy/model"

/** Attach only account-specific aggregates to the new planning snapshot.
 * The approved recommendation and original public capture dates do not move.
 * A later Insights report does not require recrawling the public profile. */
export function planningEvidenceSnapshot(strategy: SocialStrategy, reviewed: WeekEvidence[], asOf: string, planningWeek: string) {
  const { council: _privateTeam, conversation: _privateThread, ...approved } = strategy.payload
  const current = currentProposal(strategy.payload.proposal)
  // Recheck before discarding the private clarification and conversation.
  if (current?.brandMemory && !approvedRecall(strategy.payload.basis, strategy)) delete current.brandMemory
  const sources = (strategy.payload.sources ?? []).map(s => ({ ...s, capturedAt: asOf }))
  const locations = languageEvidence(sources, reviewed, strategy.payload.basis.payload.input.language)
  const proposal = current ? attachLanguageEvidence(current, locations) : null
  return {
    socialStrategy: { ...strategy, payload: { ...approved, comment:"", proposal, previousProposal: currentProposal(strategy.payload.previousProposal) } },
    evidence: modelWeeks(reviewed),
    accountModes: planningModes(reviewed, proposal, planningWeek),
  }
}
