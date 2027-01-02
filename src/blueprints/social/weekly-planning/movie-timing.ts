import { isClipSeconds, legacyClipSeconds } from "../reels/duration"
import { sensitive } from "../brand-discovery/validation"

export const maxSoundCue = 240
export type MovieClip = {
  seconds: number; speech: string
  /** Empty means no effects or ambience. Older orders left sound to the director. */
  soundCue?: string
}
export type MovieSegment = MovieClip & { action: string }
export type TitleTime = { start: number; end: number }
export type Screenplay = {
  script: string
  onScreenText: string[]
  treatment: string
  /** Absent on saved orders predating the edit timeline. */
  segments?: MovieSegment[]
  titleTimes?: TitleTime[]
  /** One-based scene choices, never an asset ID, URL or grant of rights. */
  referenceFrames?: number[]
}

/** Before the team could select scenes the studio quoted only the first still.
 * Keep this default for existing cuts. Invalid choices never add billable work. */
export function referenceSlots(value: unknown, frameCount: number): number[] | null {
  const selected = value === undefined ? [1] : value
  if (!Array.isArray(selected) || !selected.length || selected.length > 3 ||
      new Set(selected).size !== selected.length || selected.some(n =>
        !Number.isInteger(n) || n < 1 || n > frameCount)) return null
  return selected.map(n => n - 1)
}

// The existing normalized portrait media format accepts films up to one minute.
// A generation is a unit of production. A film can include several generations.
export const studioFilmSeconds = 60
export function movieTiming(value: unknown, script: string): { segments: MovieSegment[]; seconds: number } | null {
  if (typeof script !== "string" || script.length > 1800) return null
  if (value === undefined) return script.length <= 240 ? { seconds: legacyClipSeconds, segments: [] } : null
  if (!Array.isArray(value) || !value.length || value.length > 20) return null
  let seconds = 0
  for (const segment of value) {
    if (!segment || typeof segment !== "object" || Array.isArray(segment)) return null
    const hasCue = "soundCue" in segment
    if (Object.keys(segment).length !== (hasCue ? 4 : 3) ||
        !["seconds", "action", "speech"].every(key => Object.hasOwn(segment, key)) || !isClipSeconds(segment.seconds) ||
        typeof segment.action !== "string" || !segment.action.trim() || segment.action.length > 400 ||
        typeof segment.speech !== "string" || segment.speech.length > 240 || segment.speech !== segment.speech.trim()) return null
    if (hasCue && (!Object.hasOwn(segment, "soundCue") || typeof segment.soundCue !== "string" ||
        segment.soundCue.length > maxSoundCue || segment.soundCue !== segment.soundCue.trim() ||
        sensitive.test(segment.soundCue.normalize("NFKC")))) return null
    seconds += segment.seconds
  }
  const speech = value.map((s: MovieSegment) => s.speech).filter(Boolean).join(" ")
  if (seconds > studioFilmSeconds || speech !== script) return null
  return { segments: value, seconds }
}

export function validTitleTimes(value: unknown, count: number, seconds: number): boolean {
  if (value === undefined) return true
  if (!Array.isArray(value) || value.length !== count) return false
  let previousEnd = 0
  for (const t of value) {
    if (!t || typeof t !== "object" || Object.keys(t).length !== 2 ||
        !Number.isFinite(t.start) || !Number.isFinite(t.end) ||
        t.start < previousEnd || t.end - t.start < 1 / 30 || t.end > seconds) return false
    previousEnd = t.end
  }
  return true
}
