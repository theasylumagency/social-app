// Match the storage format in 0054_weekly_post_keys.sql. A valid key alone
// never establishes that a post exists in the caller's authorized batch.
export function isWeeklyPostKey(value: unknown): value is string {
  return typeof value === "string" && /^p[1-9][0-9]{0,15}$/u.test(value)
    && Number.isSafeInteger(Number(value.slice(1)))
}

/** Zero-based index for direct array lookup, or -1 for an invalid key. */
export function weeklyPostIndex(key: unknown): number {
  return isWeeklyPostKey(key) ? Number(key.slice(1)) - 1 : -1
}
