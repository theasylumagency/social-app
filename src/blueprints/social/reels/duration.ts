// Only for old untimed requests. New orders specify every generation separately.
export const legacyClipSeconds = 10

export function isClipSeconds(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 3 && value <= 15
}
