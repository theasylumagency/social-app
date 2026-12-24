import assert from "node:assert/strict"
import { randomBytes, randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { test, type TestContext } from "node:test"
import { Pool } from "pg"
import { betaClosed, betaEligible, betaMember } from "../src/lib/auth/beta"
import { createAuth } from "../src/lib/auth/create-auth"
import type { AuthEmail } from "../src/lib/auth/email"

function preserveEnv(t: TestContext) {
  for (const key of ["UNDA_ACCESS_MODE", "UNDA_BETA_MEMBER_IDS"]) {
    const old = process.env[key]
    delete process.env[key]
    t.after(() => {
      if (old === undefined) delete process.env[key]
      else process.env[key] = old
    })
  }
}

test("closed beta accepts only exact verified IDs and fails closed on configuration errors", t => {
  preserveEnv(t)
  assert.equal(betaClosed(), false)
  process.env.UNDA_ACCESS_MODE = "closed-beta"
  assert.equal(betaMember("A"), false)
  for (const ids of ["", "A,", "A,x@example.test", "A, B", "A,*", "A,\n", "a", "AB"]) {
    process.env.UNDA_BETA_MEMBER_IDS = ids
    assert.equal(betaMember("A"), false)
  }
  process.env.UNDA_BETA_MEMBER_IDS = "B,A"
  assert.equal(betaMember("A"), true)
  assert.equal(betaEligible({ id: "A", emailVerified: false }), false)
  process.env.UNDA_ACCESS_MODE = "invalid"
  assert.equal(betaClosed(), true)
  assert.equal(betaMember("A"), false)
  process.env.UNDA_ACCESS_MODE = "open"
  assert.equal(betaMember("unlisted"), true)
})

test("closed beta with existing Better Auth accounts", { skip: !process.env.DATABASE_URL }, async t => {
  preserveEnv(t)
  const connectionString = process.env.DATABASE_URL
  const schema = "beta_test_" + randomUUID().replaceAll("-", "")
  const admin = new Pool({ connectionString })
  await admin.query('CREATE SCHEMA "' + schema + '"')
  const pool = new Pool({ connectionString, options: "-c search_path=" + schema })
  t.after(async () => {
    await pool.end()
    await admin.query('DROP SCHEMA "' + schema + '" CASCADE')
    await admin.end()
  })
  await pool.query(await readFile(new URL("../db/migrations/0003_auth.sql", import.meta.url), "utf8"))
  const origin = "http://localhost:3000"
  const secret = randomBytes(48).toString("base64url")
  const password = randomBytes(32).toString("hex")
  const member = "member@example.test", excluded = "excluded@example.test", pending = "pending@example.test"
  const mail: AuthEmail[] = []
  let googleEmail = excluded
  function authServer() {
    return createAuth({
      pool, origin, secret, sendEmail: async message => { mail.push(message) },
      providers: { google: {
        clientId: "google-local-test", clientSecret: "test-only",
        getUserInfo: async () => ({ user: { name: "Tester", email: googleEmail, emailVerified: true }, data: {
          sub: googleEmail, email: googleEmail, email_verified: true,
          aud: "google-local-test", azp: "google-local-test", iss: "https://accounts.google.com",
          exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000),
          name: "Tester", given_name: "Test", family_name: "User", picture: "",
        } }),
      } },
    })
  }
  let auth = authServer()
  let clientNo = 0
  function browser() {
    const ip = "192.0.2." + ++clientNo
    const cookies = new Map<string, string>()
    const headers = () => new Headers({ "x-forwarded-for": ip, origin, "content-type":"application/json",
      cookie: Array.from(cookies, ([k, v]) => k + "=" + v).join("; ") })
    const request = async (path: string, body?: Record<string, unknown>) => {
      const response = await auth.handler(new Request(origin + "/api/auth" + path, {
        headers: headers(), ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
      }))
      for (const cookie of response.headers.getSetCookie()) {
        const pair = cookie.split(";")[0]!
        const eq = pair.indexOf("=")
        if (/Max-Age=0/i.test(cookie)) cookies.delete(pair.slice(0, eq))
        else cookies.set(pair.slice(0, eq), pair.slice(eq + 1))
      }
      return response
    }
    return { request, headers, session: () => auth.api.getSession({ headers: headers() }) }
  }
  async function google(client: ReturnType<typeof browser>, email: string) {
    googleEmail = email
    const start = await client.request("/sign-in/social", {
      provider: "google", callbackURL: "/cabinet", errorCallbackURL: "/login", requestSignUp: true,
    })
    assert.equal(start.status, 200)
    const state = new URL((await start.json()).url).searchParams.get("state")
    assert.ok(state)
    const originalFetch = globalThis.fetch
    globalThis.fetch = async input => {
      assert.equal(String(input), "https://oauth2.googleapis.com/token")
      return Response.json({ access_token: "test-only", token_type: "Bearer", expires_in: 3600 })
    }
    try {
      return (await client.request("/callback/google?code=test&state=" + encodeURIComponent(state))).headers.get("location")
    } finally { globalThis.fetch = originalFetch }
  }

  const owner = browser(), other = browser()
  for (const email of [member, excluded, pending]) {
    assert.equal((await browser().request("/sign-up/email", { name:"Tester", email, password })).status, 200)
  }
  await pool.query('UPDATE auth_user SET "emailVerified"=TRUE WHERE email<>$1', [pending])
  assert.equal((await owner.request("/sign-in/email", { email: member, password })).status, 200)
  assert.equal((await other.request("/sign-in/email", { email: excluded, password })).status, 200)
  assert.equal(await google(browser(), excluded), "/cabinet")
  const memberId = (await owner.session())!.user.id
  const pendingId = (await pool.query("SELECT id FROM auth_user WHERE email=$1", [pending])).rows[0].id
  const outsiderId = (await other.session())!.user.id
  assert.equal((await browser().request("/request-password-reset", { email: excluded })).status, 200)
  const previousToken = (await pool.query("SELECT identifier FROM auth_verification WHERE value=$1 AND identifier LIKE 'reset-password:%'", [outsiderId])).rows[0].identifier.split(":")[1]
  mail.length = 0
  process.env.UNDA_ACCESS_MODE = "closed-beta"
  process.env.UNDA_BETA_MEMBER_IDS = memberId + "," + pendingId
  auth = authServer()
  await t.test("old sessions are filtered on the server and over HTTP before account actions", async () => {
    const stale = other.headers()
    assert.equal((await owner.session())?.user.id, memberId)
    assert.equal(await other.session(), null)
    assert.equal((await other.request("/update-user", { name: "Not permitted" })).status, 401)
    const response = await auth.handler(new Request(origin + "/api/auth/get-session", { headers: stale }))
    assert.equal(await response.json(), null)
    assert.equal((await pool.query("SELECT name FROM auth_user WHERE id=$1", [outsiderId])).rows[0].name, "Tester")
  })
  await t.test("new accounts and pending verification are blocked, existing member can log in", async () => {
    assert.equal((await owner.request("/sign-up/email", { email: "another@example.test", password, name:"User" })).status, 403)
    assert.equal((await browser().request("/send-verification-email", { email: pending })).status, 403)
    assert.equal((await browser().request("/verify-email?token=old")).status, 403)
    for (const email of [excluded, pending, "new@example.test"]) {
      const login = await browser().request("/sign-in/email", { email, password })
      assert.equal(login.status, 401)
      assert.equal((await login.json()).code, "INVALID_EMAIL_OR_PASSWORD")
    }
    assert.equal((await browser().request("/sign-in/email", { email: member, password })).status, 200)
    assert.equal(mail.length, 0)
  })
  await t.test("Google callback supports an invited member and rejects linked and new outsiders even with explicit sign-up", async () => {
    for (const email of [excluded, pending, "unknown@example.test"]) {
      const client = browser()
      assert.match(await google(client, email) ?? "", /error=signup_disabled/)
      assert.equal(await client.session(), null)
    }
    const client = browser()
    assert.equal(await google(client, member), "/cabinet")
    assert.equal((await client.session())?.user.id, memberId)
    assert.equal((await pool.query("SELECT id FROM auth_user")).rowCount, 3)
    assert.equal((await pool.query('SELECT id FROM auth_account WHERE "userId"=$1', [pendingId])).rowCount, 1)
    assert.equal(mail.length, 0)
  })
  await t.test("password reset rejects old nonmember tokens and dispatches only member mail", async () => {
    const reset = await browser().request("/reset-password", { token:previousToken, newPassword:randomBytes(32).toString("hex") })
    assert.equal(reset.status, 400)
    for (const email of [excluded, pending, member]) {
      const response = await browser().request("/request-password-reset", { email })
      assert.equal(response.status, 200)
      assert.equal((await response.json()).status, true)
    }
    assert.deepEqual(mail.map(m => m.to), [member])
  })
  await t.test("removing an ID or un-verifying a user closes the active session immediately", async () => {
    process.env.UNDA_BETA_MEMBER_IDS = pendingId
    assert.equal(await owner.session(), null)
    process.env.UNDA_BETA_MEMBER_IDS = memberId
    assert.equal((await owner.session())?.user.id, memberId)
    await pool.query('UPDATE auth_user SET "emailVerified"=FALSE WHERE id=$1', [memberId])
    assert.equal(await owner.session(), null)
  })
})
