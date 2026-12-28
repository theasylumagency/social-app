import assert from "node:assert/strict"
import test from "node:test"
import { JSDOM } from "jsdom"
import nodemailer from "nodemailer"
import { createEmailSender } from "../src/lib/auth/email"
import { inlineArtwork, previewHtml } from "../src/lib/auth/email-artwork"
import { verificationEmail, passwordEmail, welcomeEmail, RESET_SECONDS, VERIFICATION_SECONDS } from "../src/lib/auth/email-messages"
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "../src/lib/auth/policy"

const user = { email: "demo@example.test", name: "ანა" }
const origin = "https://app.example.test"
const verification = origin + "/api/auth/verify-email?token=sample&callbackURL=%2Flogin%3Fnext%3D%252Fresearch"
const reset = origin + "/api/auth/reset-password/sample?callbackURL=%2Freset-password"
const messages = [
  [verificationEmail(user.email, verification), verification],
  [passwordEmail(user.email, reset), reset],
  [welcomeEmail(user, origin, "email"), origin + "/login"],
  [welcomeEmail(user, origin, "social", "google"), origin],
] as const

test("the four emails have one primary action, the same fallback, a preview, and a usable text version", () => {
  assert.equal(new Set(messages.map(([mail]) => mail.subject)).size, 4)
  for (const [message, target] of messages) {
    const { window } = new JSDOM(message.html)
    const doc = window.document
    assert.equal(doc.documentElement.lang, "ka")
    assert.equal(doc.title, message.subject)
    assert.equal(message.to, user.email)
    assert.equal(doc.querySelectorAll("h1").length, 1)
    assert.equal(doc.querySelectorAll("a.cta").length, 1)
    assert.equal(doc.querySelector("a.cta")?.getAttribute("href"), target)
    assert.deepEqual(Array.from(doc.links, a => a.getAttribute("href")), [target, "mailto:hello@unda.pro", target])
    assert.ok(message.text.includes("\n" + target + "\n"))
    assert.ok(message.text.includes("hello@unda.pro"))
    assert.ok(doc.querySelector('div[aria-hidden="true"]')?.textContent?.trim())
    assert.equal(doc.querySelector("script,form,iframe,[src^='http']"), null)
    assert.doesNotMatch(doc.body.textContent ?? "", /token=|callbackURL=|UNDA Social Operator|გთხოვთ|თქვენი/)
    for (const el of doc.querySelectorAll("h1,h2,.body,.cta")) assert.ok(message.text.includes(el.textContent!))
    window.close()
  }
})

test("one-hour confirmation and single-use password reset explain the actual flow", () => {
  const verify = messages[0][0]
  const password = messages[1][0]
  assert.equal(VERIFICATION_SECONDS, 3600)
  assert.equal(RESET_SECONDS, 1800)
  for (const copy of [verify.text, verify.html]) {
    assert.match(copy, /1 საათის/)
    assert.match(copy, /ანგარიში წარმატებით დადასტურდა/)
    assert.match(copy, /„შესვლა“/)
    assert.match(copy, /ბმულს ნუ გახსნი/)
  }
  for (const copy of [password.text, password.html]) {
    assert.match(copy, /ერთჯერადია და 30 წუთის/)
    assert.ok(copy.includes(`${PASSWORD_MIN_LENGTH}-დან ${PASSWORD_MAX_LENGTH} სიმბოლომდე`))
    assert.match(copy, /ყველა მოწყობილობაზე/)
    assert.match(copy, /ბმულს ნუ გახსნი/)
  }
})

test("welcomes distinguish entry methods and avoid injecting account names or providers", () => {
  for (const [message] of messages.slice(2)) {
    assert.match(message.text, /გამარჯობა, ანა!/)
    assert.match(message.text, /კვლევის დასაწყებად მიუთითე ვებსაიტი/)
    assert.match(message.text, /ბრენდის შეფასება და კვლევის მიგნებები/)
    assert.doesNotMatch(message.text, /ერთი მზა პოსტი/)
    assert.match(message.text, /ბარათი არ გჭირდება/)
  }
  assert.doesNotMatch(messages[2][0].text, /Google|GitHub/)
  assert.match(messages[3][0].text, /Google-ით/)
  assert.match(welcomeEmail(user, origin, "social", "github").text, /GitHub-ით/)
  for (const name of ["<img src=x onerror=alert(1)>", "https://example.org", "abc@example.com", "x".repeat(200)]) {
    const message = welcomeEmail({ ...user, name }, origin, "social", "arbitrary-provider")
    assert.ok(!message.html.includes(name) && !message.text.includes(name))
    assert.doesNotMatch(message.text, /Google|GitHub|arbitrary-provider/)
  }
})

test("Resend serializes actual inline PNGs and keeps the original links, without contacting the service", async t => {
  const message = messages[0][0]
  let payload: { html: string; text: string; attachments: { content: string; content_id: string }[] } | undefined
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    payload = JSON.parse(String(init.body))
    return Response.json({ id: "preview" })
  })
  await createEmailSender({ RESEND_API_KEY: "re_preview" })(message)
  assert.ok(payload)
  assert.equal(payload.text, message.text)
  assert.equal(payload.html, message.html)
  assert.equal(payload.attachments.length, 2)
  for (const item of payload.attachments) {
    assert.match(item.content, /^iVBORw0KGgo/)
    assert.ok(message.html.includes("cid:" + item.content_id))
  }
})

test("SMTP renders multipart text, HTML and two inline images locally, and previews work offline", async () => {
  const msg = messages[1][0]
  const stream = nodemailer.createTransport({ streamTransport: true, buffer: true })
  const { message } = await stream.sendMail({ from: "UNDA <test@example.test>", ...msg, attachments: await inlineArtwork(msg.html) })
  const mime = message.toString()
  assert.match(mime, /Content-Type: text\/plain/i)
  assert.match(mime, /Content-Type: text\/html/i)
  assert.equal(mime.match(/Content-Disposition: inline/gi)?.length, 2)
  for (const id of ["mark", "wave"]) assert.ok(mime.includes(`Content-ID: <${id}@unda.pro>`))
  const local = await previewHtml(msg.html)
  assert.equal(local.match(/data:image\/png;base64,/g)?.length, 2)
  assert.doesNotMatch(local, /cid:/)
})
