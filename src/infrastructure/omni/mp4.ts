import { isClipSeconds, legacyClipSeconds } from "../../blueprints/social/reels/duration"
// Bounded ISO BMFF container checks for a completed Omni response.
// This checks metadata, not speech fidelity or whether a player can decode every frame.
function requireBox(value: unknown): asserts value {
  if (!value) throw Error("Invalid MP4")
}

function boxes(data: Buffer) {
  const list: { kind: string; content: Buffer }[] = []
  let start = 0
  while (start < data.length) {
    requireBox(list.length < 1024 && start + 8 <= data.length)
    const length = data.readUInt32BE(start)
    const kind = data.toString("latin1", start + 4, start + 8)
    const size = length === 1 ? Number(data.readBigUInt64BE(start + 8)) : length || data.length - start
    const header = length === 1 ? 16 : 8
    requireBox(size >= header && size <= data.length - start)
    list.push({ kind, content: data.subarray(start + header, start + size) })
    start += size
  }
  return list
}

function one(list: ReturnType<typeof boxes>, name: string) {
  const found = list.filter(b => b.kind === name)
  requireBox(found.length === 1 && found[0])
  return found[0].content
}

function inspectMovie(video: Buffer) {
  const top = boxes(video)
  requireBox(top[0]?.kind === "ftyp" && one(top, "ftyp").length >= 8)
  requireBox(top.some(b => b.kind === "mdat" && b.content.length > 0))
  const movie = boxes(one(top, "moov"))
  const header = one(movie, "mvhd")
  requireBox(header[0] === 0 || header[0] === 1)
  const scale = header.readUInt32BE(header[0] ? 20 : 12)
  const ticks = header[0] ? Number(header.readBigUInt64BE(24)) : header.readUInt32BE(16)
  const seconds = ticks / scale
  requireBox(Number.isFinite(seconds))
  let width = 0, height = 0, audio = false
  for (const track of movie.filter(b => b.kind === "trak")) {
    const info = boxes(track.content)
    const media = boxes(one(info, "mdia"))
    const handler = one(media, "hdlr").toString("latin1", 8, 12)
    if (handler === "soun") audio = true
    if (handler !== "vide") continue
    const tkhd = one(info, "tkhd")
    requireBox(!width && (tkhd[0] === 0 || tkhd[0] === 1))
    const offset = tkhd[0] ? 88 : 76
    width = tkhd.readUInt32BE(offset) / 65536
    height = tkhd.readUInt32BE(offset + 4) / 65536
    requireBox(width === 720 && height === 1280)
  }
  requireBox(width && height)
  return { width, height, seconds, audio }
}

export function inspectOmniVideo(video: Buffer, expectedSeconds = legacyClipSeconds) {
  requireBox(isClipSeconds(expectedSeconds))
  const info = inspectMovie(video)
  requireBox(Math.abs(info.seconds - expectedSeconds) <= 0.5)
  return info
}

export function inspectNormalizedVideo(video: Buffer) {
  const info = inspectMovie(video)
  requireBox(info.seconds >= 3 && info.seconds <= 60)
  return info
}
