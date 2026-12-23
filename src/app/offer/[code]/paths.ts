import { authOrigin } from "../../../lib/auth/environment"

export function validId(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
}

export function entry(path: string, register = false) {
  return (register ? "/register" : "/login") + "?next=" + encodeURIComponent(path)
}

// Payment redirects must not forward the private invitation URL to the bank.
export function go(destination: string) {
  const url = new URL(destination, authOrigin())
  if (url.username || url.password ||
      (url.origin !== authOrigin() && url.origin !== "https://payment.bog.ge")) {
    throw new Error("Unexpected checkout destination")
  }
  return new Response(null, {
    status: 303,
    headers: {
      Location: url.href,
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow",
    },
  })
}
