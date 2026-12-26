import { EventEmitter } from "node:events"
import https from "node:https"
import { Readable } from "node:stream"
import type { TestContext } from "node:test"

export const key = "AQ." + "test-only-".repeat(3)

export function fake(t: TestContext, make: () => { status?: number; body: unknown }) {
  const prior = process.env.GEMINI_API_KEY
  process.env.GEMINI_API_KEY = key
  t.after(() => {
    if (prior === undefined) delete process.env.GEMINI_API_KEY
    else process.env.GEMINI_API_KEY = prior
  })
  const calls: { options: https.RequestOptions; body?: Buffer }[] = []
  t.mock.method(https, "request", (options: https.RequestOptions, reply: (r: Readable) => void) => {
    const req = new EventEmitter()
    return Object.assign(req, {
      end(body?: Buffer) {
        calls.push({ options, ...(body && {body}) })
        const response = make()
        reply(Object.assign(Readable.from([Buffer.from(JSON.stringify(response.body))]), { statusCode: response.status ?? 200 }))
      },
    })
  })
  return calls
}

function box(name: string, ...entries: Buffer[]) {
  const data = Buffer.concat([Buffer.alloc(8), ...entries])
  data.writeUInt32BE(data.length)
  data.write(name, 4)
  return data
}
export function clip(width = 720, ticks = 10_000, audio = true) {
  const mvhd = Buffer.alloc(100), tkhd = Buffer.alloc(84)
  mvhd.writeUInt32BE(1000, 12)
  mvhd.writeUInt32BE(ticks, 16)
  tkhd.writeUInt32BE(width * 65536, 76)
  tkhd.writeUInt32BE(1280 * 65536, 80)
  const media = (name: string) => box("mdia", box("hdlr", Buffer.alloc(8), Buffer.from(name)))
  return Buffer.concat([
    box("ftyp", Buffer.from("isom0000")), box("mdat", Buffer.alloc(8)),
    box("moov", box("mvhd", mvhd), box("trak", box("tkhd", tkhd), media("vide")),
      ...(audio ? [box("trak", media("soun"))] : [])),
  ])
}
