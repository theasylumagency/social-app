import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { analyzeOriginal, normalizeOriginal, originalVideoModel } from "../src/infrastructure/omni/original-video.js"
import { inspectNormalizedVideo } from "../src/infrastructure/omni/mp4.js"
import { clip, fake } from "./omni-fixtures.mjs"

function recording({ size = "120x160", duration = 3, audio = false, rotate = false, codec = "libx264" } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "film-test-"))
  const name = audio ? "test.mov" : "test.mp4"
  try {
    execFileSync("ffmpeg", [
      "-v", "error", "-f", "lavfi", "-i", `color=c=white:s=${size}:r=10:d=${duration}`,
      ...(audio ? ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono:d=" + duration, "-c:a", "pcm_s16le"] : []),
      "-c:v", codec, "-threads", "1", "-metadata", "title=private-camera-id",
      "-metadata:s:v", "handler_name=private-camera-id", name,
    ], { cwd })
    const bytes = readFileSync(join(cwd, name))
    if (rotate) {
      // Set a 90° track matrix directly. The ffmpeg CLI for this varies by release.
      const header = bytes.indexOf("tkhd") + 4
      assert.ok(header > 4 && bytes[header] === 0)
      bytes.writeInt32BE(0, header + 40)
      bytes.writeInt32BE(-65536, header + 44)
      bytes.writeInt32BE(65536, header + 52)
      bytes.writeInt32BE(0, header + 56)
    }
    return bytes
  } finally { rmSync(cwd, { recursive: true, force: true }) }
}

test("portrait MOV is padded without cropping, stripped of metadata and encoded as fast-start H.264 with AAC", async () => {
  const phone = recording({ audio: true })
  assert.ok(phone.includes("private-camera-id"))
  const { bytes, seconds, audio } = await normalizeOriginal(phone)
  assert.equal(audio, true)
  assert.ok(seconds >= 3 && seconds < 3.1)
  assert.deepEqual(inspectNormalizedVideo(bytes), { width: 720, height: 1280, seconds, audio })
  assert.ok(!bytes.includes("private-camera-id"))
  assert.ok(bytes.includes("avc1") && bytes.includes("mp4a"))
  assert.ok(bytes.indexOf("moov") < bytes.indexOf("mdat"))
  const pixels = execFileSync("ffmpeg", ["-v", "error", "-i", "pipe:0", "-frames:v", "1",
    "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1"], { input: bytes, maxBuffer: 1024 * 1024 })
  assert.ok(pixels[360]! < 15 && pixels[720 * 1279 + 360]! < 15)
  assert.ok(pixels[720 * 640]! > 230 && pixels[720 * 641 - 1]! > 230)
})

test("display rotation counts as portrait and a silent clip stays silent", async () => {
  const { bytes, seconds, audio } = await normalizeOriginal(recording({ size: "160x90", rotate: true }))
  assert.equal(seconds, 3)
  assert.equal(audio, false)
  assert.equal(inspectNormalizedVideo(bytes).audio, false)
})

test("malformed, oversize, external playlists, unsupported codecs, landscape and out-of-range footage fail locally", async t => {
  const calls = fake(t, () => ({ body: {} }))
  for (const bad of [Buffer.alloc(0), Buffer.alloc(64 * 1024 * 1024 + 1), clip(),
    Buffer.from("#EXTM3U\n#EXTINF:3\nfile:///invalid-reference\n"), recording({ duration: 2.9 }),
    recording({ duration: 60.1 }), recording({ size: "160x90" }), recording({ codec: "mpeg4" })]) {
    await assert.rejects(normalizeOriginal(bad), { code: "invalid_input" })
  }
  await assert.rejects(analyzeOriginal(recording(), "ბრენდი"), { code: "invalid_input" })
  await assert.rejects(analyzeOriginal(Buffer.alloc(40 * 1024 * 1024 + 1), "ბრენდი"), { code: "invalid_input" })
  assert.equal(calls.length, 0)
})

test("review sends only the normalized film and context, retains metering and fails closed on ambiguous model output", async t => {
  const film = await normalizeOriginal(recording({ audio: true }))
  const usage = { total_input_tokens: 2400, total_output_tokens: 200, total_thought_tokens: 40, total_tokens: 2640 }
  const answer = { summary: "თეთრი ეკრანი ჩანს.", recommendation: "დააზუსტე კადრი.",
    facebook: "სცადე თავიდან.", instagram: "რა ჩანს კადრში?", hold: true }
  let reply = JSON.stringify(answer)
  let status = 200
  const calls = fake(t, () => ({ status, body: { usage, steps: [
    { type: "user_input", content: [{ type: "text", text: "არ გაიმეორო" }] },
    { type: "model_output", content: [{ type: "text", text: reply }] },
  ] } }))
  const review = () => analyzeOriginal(film.bytes, "ბრენდის აღწერა")
  assert.deepEqual(await review(), { ...answer, usage, costUsd: 0.00132 })
  const request = JSON.parse(calls[0]!.body!.toString("utf8"))
  assert.equal(request.model, originalVideoModel)
  assert.equal(request.model, "gemini-3.5-flash-lite")
  assert.equal(request.store, false)
  assert.equal(request.stream, false)
  assert.equal(request.background, false)
  assert.equal(request.tools, undefined)
  assert.equal(request.input[0].data, film.bytes.toString("base64"))
  assert.deepEqual(request.input[0].processing, { type: "static", fps: 4 })
  assert.equal(request.input[0].mime_type, "video/mp4")
  assert.equal(JSON.parse(request.input[1].text).context, "ბრენდის აღწერა")
  assert.match(request.system_instruction, /მოუსმინე ხმას/)
  reply = ["```json", JSON.stringify({ ...answer, hold: false }), "```"].join("\n")
  assert.equal((await review()).hold, false)
  for (reply of ["invalid", JSON.stringify({ ...answer, hold: "false" }),
    JSON.stringify({ ...answer, facebook: "English only" }), JSON.stringify({ ...answer, instagram: "ა".repeat(1801) })]) {
    await assert.rejects(review(), { code: "invalid_output", costUsd: 0.00132 })
  }
  status = 429
  await assert.rejects(review(), { code: "provider", httpStatus: 429 })
  assert.equal(calls.length, 7)
})
