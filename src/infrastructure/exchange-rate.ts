/** Official USD rate of the National Bank of Georgia, kept for six hours.
 *  Null when the bank does not answer: the admin then shows dollars only. */
export async function usdToGel(request: typeof fetch = fetch): Promise<{ rate: number; date: string } | null> {
  try {
    const response = await request("https://nbg.gov.ge/gw/api/ct/monetarypolicy/currencies/en/json/?currencies=USD", {
      signal: AbortSignal.timeout(2500), next: { revalidate: 21_600 },
    } as RequestInit)
    if (!response.ok) return null
    const body = await response.json() as { date?: unknown; currencies?: { code?: unknown; quantity?: unknown; rate?: unknown }[] }[]
    const usd = body?.[0]?.currencies?.find(c => c.code === "USD")
    const rate = Number(usd?.rate) / Number(usd?.quantity)
    // A wrong unit or an empty field must not turn into a plausible-looking margin.
    return Number.isFinite(rate) && rate > 1 && rate < 10 ? { rate, date: String(body[0]!.date ?? "").slice(0, 10) } : null
  } catch { return null }
}
