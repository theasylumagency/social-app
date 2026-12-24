import { imageAmount, type ImageBucket } from "./image-costs"

// All attempts cost money, but only a delivered image can consume a credit.
// Do not silently spread costs over an inconsistent or partially priced ledger.
export function generationPerCredit(row: ImageBucket) {
  if (!row.credits || row.credits !== row.delivered) return null
  const cost = imageAmount(row, row.credits)
  return cost?.gel ?? null
}

// For analysis only. A variable fee is charged on the full checkout amount.
// Round the whole package up once, not every image in the package.
export function recoveryTetri(unitGel: number, count: number, fixedGel: number, percent: number, extraGel = 0) {
  if (![unitGel, fixedGel, percent, extraGel].every(x => Number.isFinite(x) && x >= 0) ||
    !Number.isSafeInteger(count) || count < 1 || count > 100_000 || percent >= 100) return null
  const value = ((unitGel + extraGel) * count + fixedGel) * 100 / (1 - percent / 100)
  // Correct floating point noise at exact tetri boundaries.
  const rounded = Math.ceil(value - 4 * Number.EPSILON * value)
  return Number.isSafeInteger(rounded) ? rounded : null
}
