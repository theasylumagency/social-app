import { betaEmailRequest } from "../../../lib/auth/beta-email"
import { getDatabasePool } from "../../_server/database"
import { authOrigin } from "../../../lib/auth/environment"
import { createEmailSender } from "../../../lib/auth/email"
import { betaResponse, reviewSessions } from "../../_server/beta"
import { metaOrigin } from "../../../infrastructure/meta/pilot"

export const runtime="nodejs"
export const dynamic="force-dynamic"
// The two login purposes never share cookies, credentials or identity.
function enrollment(request: Request) {
  return betaEmailRequest(request,getDatabasePool(),authOrigin(),message=>createEmailSender()(message))
}

function login(error=false){
  return betaResponse(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Review access · UNDA Social</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#151618;color:#f7f6f2;font:16px/1.5 system-ui,sans-serif}
main{width:min(100% - 44px,416px);margin:clamp(32px,12vh,160px) auto}
header{display:flex;align-items:center;gap:12px;font-size:21px;font-weight:750;letter-spacing:.04em}
svg{background:#f7f6f2;border-radius:8px}small{color:#a3d7c9;font-size:14px;font-weight:500;letter-spacing:0}
h1{font-size:30px;letter-spacing:-.8px;font-weight:620;line-height:1.25;margin:38px 0 8px}
p{color:#bcc0c5;margin:0 0 25px}label{font-size:14px;display:block;margin:16px 0 6px}
button,input{font:inherit;border-radius:9px;width:100%;padding:12px 14px}
input{background:#1e2023;border:1px solid #505155;color:inherit}
button{background:#f6f6f4;border:0;color:#17191b;cursor:pointer;margin:22px 0;font-weight:600}
a{color:#a3d7c9;text-underline-offset:4px;font-size:14px}
:focus-visible{outline:3px solid #98d7c9;outline-offset:2px}[role=alert]{color:#ffb8a8;margin:14px 0}
</style></head><body><main>
<header><svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true"><path d="M4 11Q10 3 16 9T28 7M4 17Q10 9 16 15T28 13M4 23Q10 15 16 21T28 19" fill="none" stroke="#151618" stroke-width="2.6" stroke-linecap="round"/></svg> UNDA <small>Social</small></header>
<h1>Meta reviewer sign in</h1>
<p>Use the review account supplied by UNDA to connect your own Facebook test Page, review and publish a post, and check its results. You’ll sign in to Facebook separately.</p>
<form method="post" action="/beta/login">
<label for="user">Username</label><input id="user" name="username" autocomplete="username" required maxlength="64">
<label for="pass">Password</label><input id="pass" name="password" type="password" autocomplete="current-password" required maxlength="128">
${error?'<p role="alert">Sign-in failed. Check your review credentials and try again.</p>':""}
<button type="submit">Sign in to review workspace</button></form>
<a href="/login">Back to member sign in</a>
</main></body></html>`,error?401:200)
}
export async function GET(request:Request){
  if(new URL(request.url).searchParams.has("enroll"))return enrollment(request)
  if(!reviewSessions.enabled())return betaResponse(null,404)
  return reviewSessions.authorized(request)?betaResponse(null,303,"/api/meta/review"):login()
}
export async function POST(request:Request){
  if(new URL(request.url).searchParams.has("enroll"))return enrollment(request)
  if(!reviewSessions.enabled())return betaResponse(null,404)
  if(request.headers.get("origin")!==metaOrigin)return betaResponse(null,403)
  if(request.headers.get("content-type")?.split(";")[0]!=="application/x-www-form-urlencoded")return betaResponse(null,415)
  const raw=await request.text()
  if(raw.length>1024)return betaResponse(null,400)
  const fields=new URLSearchParams(raw)
  if(fields.size!==2||!fields.has("username")||!fields.has("password"))return betaResponse(null,400)
  const cookie=reviewSessions.login(fields.get("username")!,fields.get("password")!)
  return cookie?betaResponse(null,303,"/api/meta/review",cookie):login(true)
}
