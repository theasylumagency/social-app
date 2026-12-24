import { createHash, randomBytes } from "node:crypto"
import { MetaGraphError } from "../meta/graph"
import { callbackPath, metaOrigin } from "../meta/pilot"
import type { reviewGraph, ReviewChoice } from "../meta/review"
import { createConnectionContextCipher } from "../zernio/connection-context"
import type { EncryptedConnectionContext } from "../../application/social-connections/connection-flow"

const path = "/api/meta/review"
const headers = {
  "cache-control": "private, no-store",
  "referrer-policy": "same-origin",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
}
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;")
const privacy = '<p class="note">Once Facebook returns a Page, the temporary selection expires in five minutes or when you confirm or cancel. Facebook keeps your authorization until you remove UNDA under Business integrations. <a href="https://unda.pro/privacy" rel="noreferrer">Privacy</a></p>'
const restart = '<a class="button" href="' + path + '">Back to connections</a>'
const intro = '<p>Check whether you can manage the Facebook Page owned by your business. Choose one current business portfolio and one current Page that you administer.</p>' +
  '<p>UNDA will compare your Page list with the portfolio’s Pages and verify the Page identity. Facebook’s business management permission also allows changes. UNDA only reads data here. Nothing will be published or advertised.</p>' +
  '<form action="' + path + '" method="post"><button name="action" value="start">Check Facebook access</button></form>' + privacy
function screen(title: string, body: string, status = 200) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title} · UNDA</title><style>
  *{box-sizing:border-box}body{color-scheme:dark;background:#171819;color:#f6f6f4;margin:0 auto;max-width:840px;padding:0 24px;font:16px/1.55 system-ui,sans-serif}
  header{display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid #404346;padding:24px 0;gap:16px}
  header strong{display:inline-flex;align-items:center;gap:10px;letter-spacing:.04em}header svg{background:#f7f6f2;border-radius:8px;vertical-align:middle}header span,.note{font-size:14px;color:#b5babb}
  main{max-width:600px;margin:clamp(40px,10vh,100px) 0}h1{font-size:clamp(27px,5vw,38px);letter-spacing:-.03em;line-height:1.2;margin:10px 0 24px}
  p{color:#d5d7d7}a,.label{color:#94d7c8}.label{font-size:14px}form{display:flex;align-items:center;flex-wrap:wrap;gap:12px}
  .button,button{display:inline-block;border:none;border-radius:5px;color:#141718;background:#f6f6f4;text-decoration:none;cursor:pointer;padding:11px 18px;font:600 15px/1.4 system-ui,sans-serif;margin:14px 0}
  .button:hover,button:hover{background:#94d7c8}.plain{margin:0;padding:9px;background:none;color:#d5d7d7;font-size:14px}.plain:hover{color:#94d7c8;background:none}
  dl{border-top:1px solid #404346;border-bottom:1px solid #404346;padding:12px 0}dt{font-size:13px;color:#b5babb}dd{margin:2px 0 10px;overflow-wrap:anywhere}.note{margin-top:22px}
  </style></head><body><header><div><strong><svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true"><path d="M4 11Q10 3 16 9T28 7M4 17Q10 9 16 15T28 13M4 23Q10 15 16 21T28 19" fill="none" stroke="#151618" stroke-width="2.6" stroke-linecap="round"/></svg>UNDA <span>Social</span></strong></div><form action="/beta/logout" method="post"><button class="plain">Sign out</button></form></header>
  <main><div class="label">Connections / Facebook</div><h1>${title}</h1>${body}</main></body></html>`,
    { status, headers: { ...headers, "content-type": "text/html; charset=utf-8" } })
}
function details({ business, page }: ReviewChoice) {
  return `<dl><dt>Business portfolio</dt><dd><bdi>${escape(business.name)}</bdi></dd><dt>Facebook Page</dt><dd><bdi>${escape(page.name)}</bdi></dd></dl>`
}
const issues = {
  cancelled: "Verification cancelled",
  expired: "Verification expired. Please start again.",
  permissions: "Facebook did not grant all three required permissions.",
  mismatch: "Select exactly one current portfolio and one matching Page you administer, using your own review assets.",
  unavailable: "Facebook access could not be confirmed. Try again later.",
}
type Issue = keyof typeof issues
const failure = (issue: Issue) => screen(issues[issue], restart + privacy, issue === "cancelled" ? 200 : 400)
const clean = (issue?: Issue) => new Response(null, { status: 303, headers: {
  ...headers, "referrer-policy": "no-referrer", location: metaOrigin + path + (issue ? "?issue=" + issue : ""),
} })
const reason = (error: unknown): Issue => {
  if (error instanceof MetaGraphError) {
    if (error.code === "permissions") return "permissions"
    if (["empty", "mismatch", "limit"].includes(error.code)) return "mismatch"
  }
  return "unavailable"
}

// The single Node process hosts two route bundles. Share only short-lived,
// encrypted selections in that process. A restart invalidates all flows.
type State = { state: string; expires: number }
type Selection = { id: string; sealed: EncryptedConnectionContext; choice: ReviewChoice; expires: number }
type Pending = State | Selection
const host = globalThis as typeof globalThis & { undaReviewFlowsV1?: Map<string, Pending> }
const flows = host.undaReviewFlowsV1 ??= new Map<string, Pending>()
const sessionHash = (id: string) => createHash("sha256").update(id).digest("hex")
const aad = (key: string, id: string) => "meta.review.v1:" + key + ":" + id
export const forgetReview = (sessionId: string) => { flows.delete(sessionHash(sessionId)) }
function remember(key: string, entry: Pending) {
  if (flows.size >= 128 && !flows.has(key)) throw new Error("Full")
  flows.set(key, entry)
  // Do not capture the entry or token in the timer after cancellation.
  schedule(key, entry.expires)
}
function schedule(key: string, expires: number) {
  setTimeout(() => {
    if (flows.get(key)?.expires === expires) flows.delete(key)
  }, Math.max(0, expires - Date.now())).unref()
}
async function readForm(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/x-www-form-urlencoded") return
  const stream = request.body?.getReader()
  if (!stream) return
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let size = 0, buf = ""
  for (;;) {
    const { value, done } = await stream.read()
    if (done) break
    if ((size += value.byteLength) > 256) { await stream.cancel(); return }
    buf += decoder.decode(value, { stream: true })
  }
  const form = new URLSearchParams(buf + decoder.decode())
  for (const key of form.keys()) if (!["action", "choice"].includes(key) || form.getAll(key).length !== 1) return
  return form
}

type Context = { sessionId: string; graph: ReturnType<typeof reviewGraph>; encryptionKey: string }
export async function reviewRequest(request: Request, ctx: Context) {
  const url = new URL(request.url)
  const callback = url.pathname === callbackPath
  if (!ctx.sessionId || request.url.length > 20000 || (!callback && url.pathname !== path))
    return new Response(null, { status: 404, headers })
  if (request.method !== "GET" && (request.method !== "POST" || callback)) return new Response(null, { status: 405, headers })
  if (request.method === "POST" && (request.headers.get("origin") !== metaOrigin || url.search))
    return new Response(null, { status: 403, headers })
  const key = sessionHash(ctx.sessionId)
  const { graph } = ctx
  try {
    if (callback) {
      const params = url.searchParams
      for (const k of params.keys()) if (params.getAll(k).length !== 1) return clean("expired")
      const pending = flows.get(key)
      if (!pending || !("state" in pending) || !pending.state || pending.state !== params.get("state") || pending.expires <= Date.now())
        return clean("expired")
      // Consume before any provider call or await. Reject stale responses to superseded flows.
      const inFlight = { state: "", expires: pending.expires }
      flows.set(key, inFlight)
      try {
        if (params.has("error") || params.has("error_code")) return clean("cancelled")
        const code = params.get("code")
        if (!code) return clean("expired")
        const token = await graph.exchange(code)
        const choice = await graph.discover(token)
        if (flows.get(key) !== inFlight || inFlight.expires <= Date.now()) return clean("expired")
        const id = randomBytes(32).toString("base64url")
        const sealed = createConnectionContextCipher(ctx.encryptionKey).seal(token, aad(key, id))
        remember(key, { id, sealed, choice, expires: Date.now() + 300_000 })
        return clean()
      } finally {
        if (flows.get(key) === inFlight) flows.delete(key)
      }
    }
    if (request.method === "GET") {
      const issue = url.searchParams.get("issue")
      if (issue && Object.hasOwn(issues, issue)) return failure(issue as Issue)
      const selected = flows.get(key)
      if (!selected || !("id" in selected)) return screen("Verify Facebook Page access", intro)
      if (selected.expires <= Date.now()) { flows.delete(key); return failure("expired") }
      return screen("Is this your Page?", details(selected.choice) +
        `<p>We found this Page in both your Page list and the portfolio’s owned Pages. Confirm to check its identity with a temporary Page token.</p>
        <form method="post" action="${path}"><input name="choice" type="hidden" value="${selected.id}">
        <button name="action" value="confirm">Verify this Page</button><button class="plain" name="action" value="cancel">Cancel</button></form>` + privacy)
    }
    const form = await readForm(request)
    if (!form) return new Response(null, { status: 400, headers })
    const action = form.get("action")
    if (action === "start" && !form.has("choice")) {
      const state = "rv_" + randomBytes(30).toString("base64url")
      const login = graph.loginUrl(state)
      remember(key, { state, expires: Date.now() + 600_000 })
      return screen("Choose one business and one Page",
        '<p>Use your own test assets. Select one current business portfolio and one current Page owned by that portfolio. Review Page list access, Page data access and business management before returning to UNDA.</p>' +
        '<a class="button" rel="noreferrer" href="' + escape(login) + '">Continue to Facebook ↗</a>' + privacy)
    }
    if (action !== "confirm" && action !== "cancel") return new Response(null, { status: 400, headers })
    const selected = flows.get(key)
    if (!selected || !("id" in selected) || selected.id !== form.get("choice")) return failure("expired")
    flows.delete(key)
    if (selected.expires <= Date.now()) return failure("expired")
    if (action === "cancel") return failure("cancelled")
    const token = createConnectionContextCipher(ctx.encryptionKey).open(selected.sealed, aad(key, selected.id))
    await graph.verify(token, selected.choice)
    return screen("Page access verified", details(selected.choice) +
      '<p>Facebook confirmed the Page identity. UNDA discarded the temporary access tokens. No post, ad or permanent connection was created.</p>' + restart + privacy)
  } catch (error) {
    return callback ? clean(reason(error)) : failure(reason(error))
  }
}
