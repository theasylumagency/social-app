import { VIDEO_10S_CREDITS } from "../subscriptions/catalog.mjs"
import { studioFilmSeconds } from "../../blueprints/social/weekly-planning/movie-timing"

// Pricing belongs to the order and wallet, never the creative brief.
export function movieCredits(seconds: number): number {
  const amount = seconds * VIDEO_10S_CREDITS / 10
  if (!Number.isInteger(seconds) || seconds < 3 || seconds > studioFilmSeconds || !Number.isSafeInteger(amount))
    throw Error("MOVIE_PRICING_INVALID")
  return amount
}
