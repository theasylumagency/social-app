import { publicDiscoveryPayload, type BrandDossier } from "../../blueprints/social/brand-discovery/model"
import type { ChannelStudy } from "../../blueprints/social/strategy/channel-study"
import type { SocialStrategy, StrategyView } from "../../blueprints/social/strategy/model"

export function publicBrandDossier(basis: BrandDossier): BrandDossier {
  return { ...basis, payload: publicDiscoveryPayload(basis.payload) }
}

// Keep the report and connection state. Account fingerprints are used only
// on the server when matching a strategy to the current account set.
export function publicChannelStudy(study: ChannelStudy): ChannelStudy {
  return { key: "", active: study.active, status: study.status, reports: study.reports }
}

/** Use the same boundary on the strategy page, API and nested weekly snapshot.
 * The signed recommendation, excerpts and revision comments remain intact. */
export function publicSocialStrategy(strategy: SocialStrategy): SocialStrategy {
  const payload = { ...strategy.payload, basis: publicBrandDossier(strategy.payload.basis) }
  delete payload.council
  delete payload.conversation
  if (payload.channelStudy) payload.channelStudy = publicChannelStudy(payload.channelStudy)
  if (payload.sources) payload.sources = payload.sources.map(source => ({ ...source, text: "" }))
  return { ...strategy, payload }
}

export function publicStrategyView(view: StrategyView): StrategyView {
  return {
    latest: view.latest && publicSocialStrategy(view.latest),
    active: view.active && publicSocialStrategy(view.active),
    legacy: view.legacy,
  }
}
