import assert from "node:assert/strict"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { Pool } from "pg"
import { betaEmailRequest, emailEnrollment } from "../src/lib/auth/beta-email"
import { createAuth } from "../src/lib/auth/create-auth"
import type { AuthEmail, SendAuthEmail } from "../src/lib/auth/email"

test("closed beta email registration requires mailbox proof and leaves one verified member", {
  skip: !process.env.DATABASE_URL,
}, async t => {
  const names = [
    "UNDA_ACCESS_MODE", "UNDA_BETA_MEMBER_IDS", "UNDA_BETA_EMAIL_INVITE", "UNDA_BETA_GOOGLE_INVITE",
    "UNDA_ADMIN_EMAILS", "UNDA_VISUAL_PILOT_EMAILS", "META_TRIAL_OWNER_ID",
  ]
  for (const key of names) {
    const saved = process.env[key]
    delete process.env[key]
    t.after(() => {
      if (saved === undefined) delete process.env[key]
      else process.env[key] = saved
    })
  }
  const connectionString = process.env.DATABASE_URL!
  const schema = "beta_email_" + randomUUID().replaceAll("-", "")
  const admin = new Pool({ connectionString })
  await admin.query("CREATE SCHEMA " + schema)
  const pool = new Pool({ connectionString, options: "-c search_path=" + schema })
  t.after(async () => {
    await pool.end()
    try { await admin.query("DROP SCHEMA " + schema + " CASCADE") }
    finally { await admin.end() }
  })
  await pool.query(await readFile(new URL("../db/migrations/0003_auth.sql", import.meta.url), "utf8"))

  const email = "invited@example.test"
  const name = "Invited Tester"
  const password = randomBytes(24).toString("hex")
  const hash = (s: string) => createHash("sha256").update(s).digest("hex")
  const nonce = randomBytes(32).toString("hex")
  const id = "beta_email_" + hash("unda:beta:email:v1:" + nonce + ":" + hash(email))
  const now = Math.floor(Date.now() / 1000)
  const config = (start: number, end: number) => ["v1", start, end, hash(email), nonce].join(":")
  const invite = config(now, now + 1800)
  process.env.UNDA_ACCESS_MODE = "closed-beta"
  process.env.UNDA_BETA_MEMBER_IDS = "owner"
  process.env.UNDA_BETA_EMAIL_INVITE = invite
  assert.equal(await emailEnrollment(pool), null)
  process.env.UNDA_BETA_MEMBER_IDS = "owner," + id
  for (const invalid of [config(now - 60, now), config(now + 600, now + 900), config(now, now + 1801), invite + "\n"]) {
    process.env.UNDA_BETA_EMAIL_INVITE = invalid
    assert.equal(await emailEnrollment(pool), null)
  }
  process.env.UNDA_BETA_EMAIL_INVITE = invite
  for (const key of ["UNDA_ADMIN_EMAILS", "UNDA_VISUAL_PILOT_EMAILS"]) {
    process.env[key] = email.toUpperCase()
    assert.equal(await emailEnrollment(pool), null)
    delete process.env[key]
  }
  assert.deepEqual(await emailEnrollment(pool), { until: now + 1800, confirmed: false })

  const origin = "https://app.example.test"
  const mail: AuthEmail[] = []
  const sendEmail: SendAuthEmail = async message => { mail.push(message) }
  const auth = createAuth({ pool, origin, sendEmail, providers: {}, secret: randomBytes(48).toString("hex") })
  function post(path: string, body: object, cookie = "", from = origin) {
    return new Request(origin + path, {
      method: "POST", body: JSON.stringify(body),
      headers: { origin: from, cookie, "content-type": "application/json", "x-forwarded-for": "192.0.2.1" },
    })
  }
  const enroll = (req: Request) => betaEmailRequest(req, pool, origin, sendEmail)
  const start = (address: string) => enroll(post("/beta/login?enroll=start", { email: address }))
  const finish = (cookie: string, from = origin, value = password) =>
    enroll(post("/beta/login?enroll=finish", { name, password: value }, cookie, from))
  const cookies = (res: Response) => res.headers.getSetCookie().map(s => s.split(";")[0]).join("; ")
  async function noAccount() {
    assert.equal((await pool.query("SELECT 1 FROM auth_user")).rowCount, 0)
    assert.equal((await pool.query("SELECT 1 FROM auth_account")).rowCount, 0)
    assert.equal((await pool.query("SELECT 1 FROM auth_session")).rowCount, 0)
  }

  const direct = await auth.handler(post("/api/auth/sign-up/email", { email, name, password }))
  assert.equal(direct.status, 403)
  const other = await start("other@example.test")
  assert.equal(other.status, 200)
  assert.equal(mail.length, 0)
  const sent = await start(email.toUpperCase())
  assert.equal(sent.status, 200)
  assert.equal(await sent.text(), await other.text())
  assert.equal((await start(email)).status, 200)
  assert.deepEqual(mail.map(m => m.to), [email])
  const link = mail[0]!.text.match(/https:\/\/app\.example\.test\/beta\/login\?enroll=confirm&token=[a-f0-9]{64}/)?.[0]
  assert.ok(link)
  assert.equal((await finish("")).status, 403)
  await noAccount()

  const confirm = await enroll(new Request(link))
  assert.equal(confirm.status, 303)
  assert.equal(new URL(confirm.headers.get("location")!, origin).href, origin + "/login?register=1")
  assert.match(confirm.headers.get("set-cookie") ?? "", /HttpOnly/i)
  assert.match(confirm.headers.get("set-cookie") ?? "", /Secure/i)
  const proof = cookies(confirm)
  assert.ok(proof)
  assert.equal((await finish(proof, "https://other.example.test")).status, 403)
  assert.equal((await finish(proof, origin, "short")).status, 400)
  delete process.env.UNDA_BETA_EMAIL_INVITE
  assert.equal((await finish(proof)).status, 403)
  await noAccount()

  process.env.UNDA_BETA_EMAIL_INVITE = invite
  const submissions = await Promise.all([finish(proof), finish(proof)])
  assert.deepEqual(submissions.map(r => r.status).sort(), [200, 403])
  assert.equal((await finish(proof)).status, 403)
  const replay = await enroll(new Request(link))
  assert.equal(replay.headers.get("set-cookie"), null)
  assert.equal(await emailEnrollment(pool), null)
  assert.equal((await pool.query("SELECT 1 FROM auth_verification")).rowCount, 0)
  assert.deepEqual(mail.map(m => m.to), [email, email])
  assert.deepEqual((await pool.query('SELECT id, name, email, "emailVerified" FROM auth_user')).rows,
    [{ id, email, name, emailVerified: true }])
  assert.deepEqual((await pool.query('SELECT "userId", "providerId" FROM auth_account')).rows,
    [{ userId: id, providerId: "credential" }])
  assert.equal((await pool.query("SELECT 1 FROM auth_session")).rowCount, 0)

  delete process.env.UNDA_BETA_EMAIL_INVITE
  const login = await auth.handler(post("/api/auth/sign-in/email", { email, password }))
  assert.equal(login.status, 200)
  const headers = new Headers({ origin, cookie: cookies(login) })
  const session = () => auth.api.getSession({ headers })
  assert.equal((await session())?.user.id, id)
  process.env.UNDA_BETA_MEMBER_IDS = "owner"
  assert.equal(await session(), null)
})
