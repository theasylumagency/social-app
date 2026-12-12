// The profile stores an address only. Fetching sites uses the separate discovery policy.
export function brandWebsite(input: string): string | null {
  const value = input.trim()
  if (!value) return ""
  if (/[\s\\]/u.test(value) || /\p{Cc}/u.test(value)) return null
  const address = /^https?:\/\//i.test(value) ? value : "https://" + value
  if (address.length > 250 || !/^https?:\/\/[^/?#]/i.test(address)) return null
  try {
    const url = new URL(address)
    const authority = address.split("/")[2]!.split(/[?#]/)[0]!
    if (url.username || url.password || /[@%]/.test(authority)) return null
    const labels = url.hostname.split(".")
    if (labels.length < 2 || url.hostname.length > 253 ||
        labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) return null
    return address
  } catch { return null }
}
