import { isClipSeconds, legacyClipSeconds } from "../../blueprints/social/reels/duration"
import { call, OmniError, omniModel } from "./transport"
import sharp from "sharp"
import { omniMeter, type OmniMeter } from "./meter"
import { inspectOmniVideo } from "./mp4"

export type { OmniMeter }
export type OmniPhoto = { data: Buffer; mimeType: string }
export type OmniInput = { prompt: string; voice?: string; seconds?: number } & (
  { photos: readonly OmniPhoto[]; photo?: never } | { photo: OmniPhoto; photos?: never }
)
export type OmniResult = OmniMeter & {
  video: Buffer; audio: boolean; seconds: number; width: number; height: number
}
export { OmniError, omniModel }
const MiB = 1024 * 1024
// https://aistudio.google.com/docs/omni#limitations
// Google TTS names don't select a voice in Omni's video endpoint.
export const omniVoices: readonly string[] = Object.freeze([])
export async function validateOmniPhotos(photos: readonly OmniPhoto[]) {
  if (!Array.isArray(photos) || photos.length < 1 || photos.length > 3) throw new OmniError("invalid_input")

  for (const photo of photos) {
    if (!photo || typeof photo !== "object") throw new OmniError("invalid_input")
    const { data, mimeType } = photo
    if (!Buffer.isBuffer(data) || !data.length || data.length > 8 * MiB ||
        !["image/jpeg", "image/png", "image/webp"].includes(mimeType)) throw new OmniError("invalid_input")
    try {
      const image = sharp(data, { failOn: "warning", limitInputPixels: 40_000_000 })
      const meta = await image.metadata()
      if ("image/" + meta.format !== mimeType || (meta.pages ?? 1) !== 1) throw Error()
      await image.resize(1, 1).raw().toBuffer()
    } catch { throw new OmniError("invalid_input") }
  }
}

export async function prepareOmniRequest(input: OmniInput) {
  const { prompt, photo, voice, seconds = legacyClipSeconds } = input
  if (!isClipSeconds(seconds) ||
      voice !== undefined || typeof prompt !== "string" || !prompt.trim() || prompt.length > 16_000) {
    throw new OmniError("invalid_input")
  }
  if (photo !== undefined && input.photos !== undefined) throw new OmniError("invalid_input")
  const photos = photo !== undefined ? [photo] : input.photos
  await validateOmniPhotos(photos)
  return Buffer.from(JSON.stringify({
    model: omniModel,
    input: [
      ...photos.map(p => ({ type: "image", mime_type: p.mimeType, data: p.data.toString("base64") })),
      { type: "text", text: prompt },
    ],
    response_format: { type: "video", aspect_ratio: "9:16", resolution: "720p", duration: seconds + "s" },
    background: false, stream: false, store: false,
  }))
}

// Only metadata is requested. Visibility does not guarantee quota or rendering.
export async function testOmniAccess(): Promise<boolean> {
  try { return (await call()).name === "models/" + omniModel }
  catch { return false }
}

export async function renderOmni(input: OmniInput): Promise<OmniResult> {
  const { seconds = legacyClipSeconds } = input
  const doc = await call(await prepareOmniRequest(input), "render", seconds)
  const meter = omniMeter(doc.usage, "render", seconds)
  try {
    // The REST API returns steps. Only inspect the model output, not echoed sources.
    let parts = Array.isArray(doc.steps) ? doc.steps.flatMap(step =>
      step?.type === "model_output" && Array.isArray(step.content) ? step.content.filter((p: { type?: unknown }) => p?.type === "video") : []
    ) : []
    // Match the original cups pilot. Some response shapes provide output
    // aliases instead of steps. Never scan arbitrary nested content for media.
    if (!parts.length && doc.output_video && typeof doc.output_video === "object" && !Array.isArray(doc.output_video)) {
      parts = [doc.output_video]
    }
    if (!parts.length && Array.isArray(doc.outputs)) parts = doc.outputs.filter(p => p?.type === "video")
    const part = parts[0]
    if (parts.length !== 1 || (part.mime_type !== undefined && part.mime_type !== "video/mp4") ||
        typeof part.data !== "string" || !part.data.length) throw Error()
    const video = Buffer.from(part.data, "base64")
    if (video.toString("base64") !== part.data) throw Error()
    return { video, ...inspectOmniVideo(video, seconds), ...meter }
  } catch { throw new OmniError("invalid_output", 200, meter) }
}
