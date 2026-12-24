import test from "node:test"
import assert from "node:assert/strict"
import { createHash, randomBytes } from "node:crypto"
import { createReviewSessions, type ReviewStore } from "../src/infrastructure/web/beta-session"
import { metaOrigin } from "../src/infrastructure/meta/pilot"

const secret=randomBytes(32).toString("base64url")
const config={NODE_ENV:"test" as const,UNDA_ACCESS_MODE:"closed-beta",META_TRIAL_ENABLED:"true",BETTER_AUTH_URL:metaOrigin,
  BILLING_MODE:"flitt-sandbox", UNDA_REVIEW_UNTIL:"1999999999",UNDA_REVIEW_DIGEST:createHash("sha256").update(secret).digest("hex")}
const req=(cookie:string)=>new Request(metaOrigin+"/api/meta/review",{headers:{cookie}})
const now=1800000000000

test("only the isolated reviewer account gets a session, and only while the beta is active",()=>{
  for(const overrides of [{UNDA_ACCESS_MODE:"open"},{UNDA_ACCESS_MODE:""},{META_TRIAL_ENABLED:"false"},
    {UNDA_REVIEW_UNTIL:"1800000000"},{SOCIAL_PUBLISHING_ENABLED:"true"},{BILLING_MODE:"live"},
    {BETTER_AUTH_URL:"https://example.com"},{UNDA_REVIEW_DIGEST:""},{UNDA_REVIEW_UNTIL:""}]){
    const sessions=createReviewSessions(new Map(),{...config,...overrides} as NodeJS.ProcessEnv,()=>now)
    assert.equal(sessions.login("meta-review",secret),null)
  }
})

test("reviewer sessions cannot be used as member sessions or reused after sign-out",()=>{
  const store:ReviewStore=new Map()
  const env={...config} as NodeJS.ProcessEnv
  let time=now
  const sessions=createReviewSessions(store,env,()=>time)
  assert.equal(sessions.login("meta-review","wrong"),null)
  assert.equal(sessions.login("unknown",secret),null)
  const issued=sessions.login("meta-review",secret)!
  assert.match(issued,/^__Host-unda-review=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=3600; Secure; HttpOnly; SameSite=Lax$/)
  assert.ok(!issued.includes(secret))
  const token=issued.split(";")[0]!
  const user=sessions.authorized(req(token))
  assert.ok(user)
  assert.equal(sessions.authorized(req(token+"; "+token)),null)
  assert.equal(sessions.authorized(req("unda.session_token="+token.split("=")[1])),null)
  assert.equal(sessions.authorized(req(token+"a")),null)
  assert.match(sessions.logout(req(token)),/Max-Age=0/)
  assert.equal(sessions.authorized(req(token)),null)
  const next=sessions.login("meta-review",secret)!
  assert.notEqual(next,issued)
  time+=3600000
  assert.equal(sessions.authorized(req(next)),null)
  const last=sessions.login("meta-review",secret)!
  env.UNDA_REVIEW_DIGEST="0".repeat(64)
  assert.equal(sessions.authorized(req(last)),null)
  assert.equal(store.size,0)
})
