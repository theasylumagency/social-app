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

export type SiteState="unknown"|"existing"|"none"|"building"
export function siteState(choice:string,website:string):SiteState|null {
  if(website)return choice&&choice!=="existing"&&choice!=="unknown"?null:"existing"
  if(!choice||choice==="unknown")return "unknown"
  return choice==="existing"||choice==="building"||choice==="none"?choice:null
}

export function siteHost(website:string) {
  const url=brandWebsite(website)
  return url?new URL(url).hostname.replace(/^www\./,""):""
}
