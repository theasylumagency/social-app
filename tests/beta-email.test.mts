import test from "node:test"
import assert from "node:assert/strict"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime"
import { JSDOM } from "jsdom"
import { AuthForm, EmailRegistration } from "../src/app/(auth)/auth-form"
import { emailEnrollment } from "../src/lib/auth/beta-email"
import { createHash, randomBytes } from "node:crypto"
import type { Pool } from "pg"

test("email invitation shows an email challenge before password choices and hides both after expiration",()=>{
  const until=Math.floor(Date.now()/1000)+1800
  const page=(deadline:number|null,confirmed:boolean)=>JSDOM.fragment(renderToStaticMarkup(createElement(EmailRegistration,
    {until:deadline,confirmed,invalid:false})))
  const start=page(until,false)
  assert.ok(start.querySelector("[data-email-invite] input[type=email]"))
  assert.equal(start.querySelector("input[type=password]"),null)
  assert.match(start.textContent!,/თბილისის დროით \d{2}:\d{2}/)
  const finish=page(until,true)
  assert.ok(finish.querySelector("input[autocomplete=new-password]"))
  assert.equal(finish.querySelector("input[type=email]"),null)
  assert.equal(page(null,false).querySelector("form"),null)
  assert.equal(page(null,true).querySelector("[data-email-invite]"),null)
  for (const emailInvite of [true,false]) {
    const login=createElement(AuthForm,{mode:"login",closedBeta:true,emailInvite})
    const page=JSDOM.fragment(renderToStaticMarkup(createElement(AppRouterContext.Provider,{value:{} as AppRouterInstance},login)))
    assert.equal(!!page.querySelector('a[href="/login?register=1"]'),emailInvite)
    assert.equal(page.querySelector('a[href^="/register"]'),null)
  }
})

test("invalid email grants and protected addresses are rejected before any query",async t=>{
  const save={...process.env}
  t.after(()=>{process.env=save})
  const sha=(s:string)=>createHash("sha256").update(s).digest("hex")
  const addr="tester@example.test"
  const nonce=randomBytes(32).toString("hex"), digest=sha(addr)
  const id="beta_email_"+sha("unda:beta:email:v1:"+nonce+":"+digest)
  const now=Math.floor(Date.now()/1000)
  const issue=(a:number,b:number)=>["v1",a,b,digest,nonce].join(":")
  const pool={} as Pool
  process.env.UNDA_ACCESS_MODE="closed-beta"
  process.env.UNDA_BETA_MEMBER_IDS=id
  delete process.env.UNDA_BETA_GOOGLE_INVITE
  for(const raw of ["",issue(now-1,now),issue(now+10,now+100),issue(now,now+1801),issue(now,now+100)+"x"]){
    process.env.UNDA_BETA_EMAIL_INVITE=raw
    assert.equal(await emailEnrollment(pool),null)
  }
  process.env.UNDA_BETA_EMAIL_INVITE=issue(now,now+120)
  for(const key of ["UNDA_ADMIN_EMAILS","UNDA_VISUAL_PILOT_EMAILS"]){
    process.env[key]=addr.toUpperCase()
    assert.equal(await emailEnrollment(pool),null)
    delete process.env[key]
  }
  process.env.UNDA_BETA_MEMBER_IDS="another"
  assert.equal(await emailEnrollment(pool),null)
  process.env.UNDA_BETA_MEMBER_IDS=id
  process.env.UNDA_ACCESS_MODE="open"
  assert.equal(await emailEnrollment(pool),null)
})
