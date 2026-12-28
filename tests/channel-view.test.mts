import assert from "node:assert/strict"
import test from "node:test"
import type { Job } from "../src/infrastructure/postgres/channel-store"
import { channelView, type ChannelScreen } from "../src/infrastructure/web/channel-view"

const id = "ccdc7d7d-c1a5-4318-a86e-d0b73cba54de"
const stamp = new Date("2026-12-26T00:00:00.000Z")
const privatePath = "/api/meta/trial?panel=channels&amp;brand=brand-A"
const preview = privatePath + "&amp;id=" + id
const draft: Job = {
  id, channel: "instagram", destination_id: "23", label: "@test_unda", kind: "image", caption: "ქართული ☕",
  state: "draft", created_at: stamp, approved_at: null, updated_at: stamp, source_reel: null, container_id: null,
  media_id: null, permalink: null, results: null, measured_at: null,
}
const fb: Job = { ...draft, channel: "facebook", label: "Test UNDA", kind: "reel", source_reel: id }
const waiting: Job = { ...draft, state: "waiting", approved_at: stamp, container_id: "987" }
const published: Job = { ...waiting, state: "published", media_id: "789", permalink: "https://www.instagram.com/p/Ab_c-12/" }
const screen: ChannelScreen = {
  brandId: "brand-A", pageName: "Test UNDA", expected: "test_unda", connected: true, available: true,
  stories: true, csrf: "session-key", confirm: "one-use-confirmation-key", reels: [{ id, label: "მზა ვიდეო" }],
  visuals: Array.from({ length: 6 }, (_, i) => ({ id: "asset-" + i, label: "ფოტო " + i, ratio: "1:1" })),
  jobs: [draft, fb, waiting, published], job: null, slots: 1, notice: "",
}
const render = (job: Job | null = null, opts: Partial<ChannelScreen> = {}) => channelView({ ...screen, job, ...opts })
const forms = (html: string) => [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)].map(m => m[0])
const input = (key: string, value: string) => `name="${key}" value="${value}"`
const action = (html: string, value: string) => forms(html).find(form => form.includes(input("action", value)))
const format = (html: string, value: string) => forms(html).find(form => form.includes(input("format", value)))

test("the private workspace offers drafts and connection management without any one-click publication", () => {
  const html = render()
  assert.ok(html.includes(`href="${preview}"`))
  assert.ok(action(html, "disconnect") && action(html, "connect"))
  assert.ok(!html.includes(screen.confirm))
  assert.ok(!action(html, "approve") && !action(html, "publish") && !action(html, "refresh"))
  for (const form of forms(html)) {
    assert.ok(form.startsWith(`<form method="post" action="${privatePath}">`))
    assert.ok(form.includes(input("csrf", screen.csrf)))
    assert.equal(form.match(/name="action"/g)?.length, 1)
  }
  for (const key of ["facebook-reel", "instagram-reel", "instagram-image", "instagram-carousel", "instagram-story", "instagram-video_story"]) {
    const form = format(html, key)
    assert.ok(form && form.includes(input("action", "draft")))
    assert.equal(form.includes('name="reel"'), key.endsWith("reel") || key.endsWith("video_story"))
    assert.equal(form.includes(input("caption", "")), key.endsWith("story"))
    assert.equal(form.includes("<textarea"), !key.endsWith("story"))
  }
  const carousel = format(html, "instagram-carousel")!
  assert.equal(carousel.match(/name="image"/g)?.length, 5)
  assert.equal(carousel.match(/name="image" required/g)?.length, 2)
  assert.ok(html.includes("/cabinet/brand?visual=asset&amp;id=asset-1"))
})

test("IG, Stories and media controls reflect connections, verified type and usable assets", () => {
  const disabled = render(null, { available: false, connected: false })
  assert.ok(!action(disabled, "connect") && !action(disabled, "disconnect"))
  assert.ok(format(disabled, "facebook-reel") && !disabled.includes('value="instagram-'))
  const disconnected = render(null, { connected: false })
  assert.ok(action(disconnected, "connect") && !action(disconnected, "disconnect"))
  assert.ok(!disconnected.includes('value="instagram-'))
  const creator = render(null, { stories: false })
  assert.ok(!format(creator, "instagram-story") && !format(creator, "instagram-video_story"))
  assert.ok(format(creator, "instagram-reel") && format(creator, "instagram-image"))
  assert.ok(!format(render(null, { visuals: screen.visuals.slice(0, 1) }), "instagram-carousel"))
  assert.ok(!action(render(null, { visuals: [], reels: [] }), "draft"))
})

test("draft confirmation is bound to a single preview, with separate IG preparation and FB publication warnings", () => {
  const html = render(draft)
  const approve = action(html, "approve")
  assert.ok(html.includes(`src="${preview}&amp;slot=0"`) && html.includes("30 წუთით") && html.includes("ცალკე დაადასტურებ"))
  assert.ok(approve?.includes(input("csrf", screen.confirm)) && approve.includes(input("id", id)))
  assert.ok(!action(html, "publish") && !html.includes(screen.csrf))
  assert.ok(!html.includes("/api/meta/media/"))
  const facebook = render(fb)
  assert.match(facebook, /<video controls playsinline/)
  assert.ok(action(facebook, "approve")?.includes("Facebook-ზე საჯაროდ გამოქვეყნება"))
  assert.ok(!action(facebook, "publish") && !facebook.includes("30 წუთით"))
  const carousel = render({ ...draft, kind: "carousel" }, { slots: 3 })
  assert.deepEqual([...carousel.matchAll(/&amp;slot=(\d)"/g)].map(m => m[1]), ["0", "1", "2"])
  assert.ok(!action(render({ ...draft, kind: "carousel" }, { slots: 1 }), "approve"))
})

test("IG waiting permits status checks with session CSRF, final publication needs a prepared parent and separate confirmation", () => {
  const children = render({ ...waiting, kind: "carousel", container_id: null }, { slots: 3 })
  assert.ok(action(children, "refresh") && !action(children, "publish"))
  const html = render(waiting)
  assert.ok(action(html, "refresh")?.includes(input("csrf", screen.csrf)))
  assert.ok(action(html, "publish")?.includes(input("csrf", screen.confirm)))
  assert.ok(action(html, "publish")?.includes("Instagram-ზე საჯაროდ გამოქვეყნება"))
  assert.ok(!action(html, "approve"))
  for (const opts of [{ confirm: "" }, { connected: false }, { slots: 0 }]) {
    assert.ok(!action(render(draft, opts), "approve"))
    assert.ok(!action(render(waiting, opts), "publish"))
  }
  assert.ok(!action(render({ ...waiting, kind: "video_story" }, { stories: false }), "publish"))
  assert.ok(render({ ...waiting, kind: "video_story" }).includes("24 საათით"))
})

test("processing and ambiguous outcomes never offer a write retry; only FB with a media ID offers refresh", () => {
  for (const state of ["unknown", "processing", "publishing", "preparing", "failed"] as const) {
    for (const job of [fb, draft]) {
      const html = render({ ...job, state, media_id: "789" })
      assert.ok(!action(html, "approve") && !action(html, "publish") && !html.includes(screen.confirm))
      assert.equal(!!action(html, "refresh"), job === fb && (state === "unknown" || state === "processing"))
    }
  }
  assert.ok(!action(render({ ...fb, state: "unknown" }), "refresh"))
})

test("published results show only aggregate counts, distinguish zero from missing and constrain external links", () => {
  const html = render({ ...published, results: { views: 0, comments: -1, likes: null, user: "private-data" }, measured_at: stamp })
  assert.ok(html.includes(`href="${published.permalink}"`))
  assert.ok(html.includes("ნახვები</dt><dd>0") && html.includes("კომენტარები</dt><dd>—"))
  assert.ok(action(html, "refresh") && !html.includes("private-data") && !html.includes(screen.confirm))
  assert.ok(!render({ ...published, permalink: published.permalink + "?token=hidden" }).includes("hidden\" target="))
  const url = "https://www.facebook.com/reel/789/"
  const reel = render({ ...fb, state:"published", media_id:"789", permalink:url, results:{views:5,reach:null,reactions:0} })
  assert.ok(reel.includes(`href="${url}"`))
  assert.ok(action(reel,"refresh")?.includes("შედეგების განახლება"))
  assert.ok(reel.includes("დაკვრები</dt><dd>5") && reel.includes("განმეორებითი დაკვრებიც"))
  assert.ok(reel.includes("რეაქციები</dt><dd>0") && reel.includes("მიღწევა</dt><dd>—"))
  assert.ok(!render({ ...fb, state: "published", media_id: "12", permalink: url }).includes(url))
})

test("text, attributes, paths and notices are escaped, no scripts or third-party embeds", () => {
  const attack = '"><script>throw "x"</script>&'
  const forged = { ...published, caption: attack, label: attack, permalink: "javascript:alert(1)" }
  const opts = { notice: attack, brandId: attack, expected: attack, csrf: attack, pageName: attack, jobs: [forged],
    reels: [{ id: attack, label: attack }], visuals: [{ id: attack, ratio: attack, label: attack }] }
  for (const html of [render(null, opts), render(forged, opts)]) {
    assert.doesNotMatch(html, /<script|<iframe|javascript:|https?:\/\/|onerror=/i)
    assert.ok(html.includes("&quot;&gt;&lt;script&gt;") && html.includes("%3Cscript%3E"))
  }
})

test("a private original offers separate, explicit transfer and scheduled publication decisions",()=>{
  const recording:Job={...fb,channel:"instagram",source_reel:null,source_video:id,ai_generated:false}
  const html=render(recording)
  const scheduled=action(html,"schedule")
  assert.ok(scheduled&&scheduled.includes(input("csrf",screen.confirm)))
  assert.ok(scheduled.includes('name="at" required') && scheduled.includes('name="permission" value="publish" required'))
  assert.ok(scheduled.includes('name="reviewed" value="confirmed" required'))
  assert.match(html,/30 წუთით/)
  assert.doesNotMatch(html,/AI-ით შეიქმნა/)
  assert.match(render({...recording,ai_generated:true}),/AI-ით შეიქმნა/)
  assert.ok(!action(render(fb),"schedule"))
  assert.ok(!action(render(recording,{confirm:""}),"schedule"))
  const queued=render({...recording,scheduled_at:stamp})
  assert.ok(action(queued,"unschedule"))
  assert.ok(!action(queued,"approve")&&!action(queued,"publish")&&!action(queued,"schedule"))
  assert.match(queued,/დაგეგმილია/)
})
