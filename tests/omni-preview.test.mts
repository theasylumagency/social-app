import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import test from "node:test"
import { fileURLToPath } from "node:url"
import sharp from "sharp"
import { buildOmniPreview, videoOutputUsd } from "../scripts/omni/preview.mjs"

const speech = "„ორი ერთნაირი ჭიქა? წყვილი კი, ზუსტად ერთნაირი — ვერა. ნახე, სად გაჩერდა ლურჯი მინანქარი. შენ რომელს აირჩევდი?“"

test("text preview is a portrait Interactions request with exact Georgian narration", () => {
  const body = buildOmniPreview()
  assert.ok(typeof body.input === "string")
  assert.deepEqual(body, {
    model: "gemini-omni-1.2-flash",
    input: body.input,
    response_format: { type: "video", aspect_ratio: "9:16", resolution: "720p", duration: "10s" },
  })
  assert.ok(body.input.includes(speech))
  assert.match(body.input, /ქართულად/)
  assert.match(body.input, /მუსიკის გარეშე/)
  assert.match(body.input, /არ გამოჩნდეს ტექსტი, სუბტიტრები ან ლოგო/)
  assert.doesNotMatch(body.input, /თანდართული ფოტო/)
})

test("JPEG is optional, inline and preserved exactly, with a Georgian reference instruction", async () => {
  const jpeg = await sharp({ create: { width: 2, height: 2, channels: 3, background: "blue" } }).jpeg().toBuffer()
  const before = jpeg.toString("base64")
  const { input } = buildOmniPreview(new Uint8Array(jpeg))
  assert.ok(typeof input !== "string")
  assert.deepEqual(input[0], { type: "image", mime_type: "image/jpeg", data: before })
  assert.equal(input[1].type, "text")
  assert.match(input[1].text, /თანდართული ფოტო/)
  assert.ok(input[1].text.includes(speech))
  assert.doesNotMatch(input[1].text, /base64|data:image/)
})

test("rejects empty, wrong-format and truncated JPEG input", () => {
  for (const data of [[], [137, 80, 78, 71], [255, 216, 255, 224]]) {
    assert.throws(() => buildOmniPreview(new Uint8Array(data)), /JPEG/)
  }
})

test("CLI prints only a local text preview and distinguishes output estimate from spend", () => {
  const file = fileURLToPath(new URL("../scripts/omni/preview.mts", import.meta.url))
  const output = execFileSync(process.execPath, ["--import", "tsx", file], { encoding: "utf8", env: { NODE_ENV: "test" } })
  assert.equal(videoOutputUsd, 0.69504)
  assert.ok(output.includes(speech))
  assert.ok(output.includes("$0.69504"))
  assert.ok(output.includes("რეალური ხარჯი $0."))
  assert.doesNotMatch(output, /data:image|base64|mime_type|\/9j\//)
})
