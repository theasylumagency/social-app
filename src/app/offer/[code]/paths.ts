import { authOrigin } from "../../../lib/auth/environment"

export function validId(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
}

export function entry(path: string, register = false) {
  return (register ? "/register" : "/login") + "?next=" + encodeURIComponent(path)
}

const privateHeaders = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
}

export function go(destination: string) {
  const origin = authOrigin()
  const url = new URL(destination, origin)
  if (!destination.startsWith("/") || destination.startsWith("//") ||
      url.username || url.password || url.origin !== origin) {
    throw new Error("Unexpected local destination")
  }
  return new Response(null, { status: 303, headers: { ...privateHeaders, Location: url.href } })
}

// End the form submission here. Only the resulting document navigates to the
// bank, so the application's form-action policy can remain same-origin.
export function checkoutResponse(destination: string, plan = false) {
  const local = /^\/(?:offer|payment\/bog)\/([^/]+)$/.exec(destination)
  if (local && validId(local[1]!)) return go(destination)

  const url = new URL(destination)
  if (!destination.startsWith("https://payment.bog.ge/") || url.origin !== "https://payment.bog.ge" ||
      url.username || url.password || url.hash || url.searchParams.getAll("order_id").length !== 1 ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(url.searchParams.get("order_id")!)) {
    throw new Error("Unexpected checkout destination")
  }
  const href = url.href.replaceAll("&", "&amp;").replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  return new Response(`<!doctype html>
<html lang="ka">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="referrer" content="no-referrer">
<title>${plan ? "გადახდა" : "გადახდა საქართველოს ბანკში"} · UNDA</title>
<meta http-equiv="refresh" content="0;url=${href}">
</head>
<body><main>
<h1>${plan ? "გადახდის გვერდი იხსნება…" : "გადადი საქართველოს ბანკში"}</h1>
<p>თუ გადახდის გვერდი ავტომატურად არ გაიხსნა, გამოიყენე ბმული.</p>
<a href="${href}" rel="noreferrer" referrerpolicy="no-referrer">${plan ? "გადახდა" : "გადადი საქართველოს ბანკში"}</a>
</main></body></html>`, {
    status: 200,
    headers: {
      ...privateHeaders,
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      "X-Content-Type-Options": "nosniff",
    },
  })
}
