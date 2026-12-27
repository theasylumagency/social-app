import type { ProductionCapabilities } from "../weekly-planning/production"
import { businessObservations, describeSituation, type AudienceResearch } from "./audience-research"
import { culturalContext, type CountryCalendar } from "../calendar"
import type { BrandDossier } from "../brand-discovery/model"
import type { CreativeInput } from "./model"
import type { PostChannel } from "../weekly-planning/posts"

/** Explicit allowlist. This can run directly after discovery without any weekly strategy. */
export function compileCreativeInput(basis: BrandDossier, platforms: PostChannel[], period?: { week: string; pack?: CountryCalendar; regions?: string[] }, research?: AudienceResearch, production?: ProductionCapabilities): CreativeInput {
  const audiences = (basis.payload.landscape?.entries ?? []).map(entry => ({
    name: entry.audience.name,
    situation: entry.source === "operator" ? entry.audience.buyingSituation : entry.audience.description,
  }))
  return {
    ...businessObservations(basis),
    ...(research ? { audienceHypotheses: research.situations.map(describeSituation) } : {}),
    audiences, platforms: [...new Set(platforms)],
    ...(production ? { production: { aiVideo: production.aiVideo, instagramVideoStory: production.instagramVideoStory } } : {}),
    ...(period ? { calendar: culturalContext(period.week, period.pack, period.regions) } : {}),
  }
}
