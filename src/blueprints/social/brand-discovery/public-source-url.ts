// URLs are picked from the verified study, never supplied by the author.
// Reject credentials, private targets, query secrets and non-web schemes.
export function publicSourceUrl(raw: string | null): string | null {
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || !url.hostname.includes(".") ||
      /(?:^|\.)localhost\.?$|\.local\.?$|^\d+\.\d+\.\d+\.\d+$|:/iu.test(url.hostname)) return null
    for (const key of [...url.searchParams.keys()]) {
      if (/token|auth|password|signature|api[_-]?key|session|secret/iu.test(key)) return null
      if (/^(?:utm_|fbclid|gclid)/iu.test(key)) url.searchParams.delete(key)
    }
    url.hash = ""
    return url.href
  } catch { return null }
}

