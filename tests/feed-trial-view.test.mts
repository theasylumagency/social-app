import test from "node:test"
import assert from "node:assert/strict"
import { load } from "cheerio"
import type { FeedPage, FeedReport, FeedStory } from "../src/blueprints/social/weekly-planning/feed-trial"
import { feedTrialHtml } from "../src/experiments/feed-trial-view"

function story(day: number, text: string): FeedStory {
  return { day, title: text, format: "video", caption: text, frames: [text], keep: text, sound: text, needs: text }
}

function report(text: string): FeedReport {
  const page: FeedPage = {
    channel: "instagram", a: "briefed",
    strategy: { audience: text, attention: text, promise: text, otherChannels: text, signal: text, uncertainty: text },
    intent: { first: text, next: text }, director: text,
    open: { posts: [story(4, "თავისუფალი")], whyReturn: text },
    briefed: { posts: [story(2, "დავალებით")], whyReturn: text },
    selection: { posts: [story(14, text), story(7, text), story(8, text), story(1, text)], whyReturn: text },
  }
  return {
    name: text, week: "2026-12-28", elapsedMs: 12000, calls: 3, models: [text], costUsd: 0.1234,
    pages: [page, { ...page, channel: "facebook", a: "open", selection: page.open }],
  }
}

test("calendar days follow the local Monday across years and both blind orders have a closed key", () => {
  const input = report("ტექსტი")
  const before = structuredClone(input)
  const $ = load(feedTrialHtml(input))
  assert.deepEqual(input, before)
  assert.deepEqual($("#feed-0 time").map((_, t) => $(t).attr("datetime")).get(),
    ["2026-12-28", "2027-01-03", "2027-01-04", "2027-01-10"])
  assert.equal($("#feed-0 .calendar > *").length, 14)
  assert.equal($("#feed-1 .calendar > *").length, 7)
  assert.match($("#feed-0 .week").last().find("h2").text(), /წინასწარი/)
  assert.equal($("#compare-0-a .caption").text(), "დავალებით")
  assert.equal($("#compare-0-b .caption").text(), "თავისუფალი")
  assert.equal($("#compare-1-a .caption").text(), "თავისუფალი")
  assert.equal($("#compare-1-b .caption").text(), "დავალებით")
  assert.equal($("details.key:not([open])").length, 2)
  assert.match($("#compare-0 .key dd").first().text(), /სტრატეგისგან/)
  assert.match($("#compare-1 .key dd").first().text(), /თავად/)
  assert.equal($(".pair aside,.pair .key").length, 0)
  assert.match($("footer details:not([open])").text(), /12 წმ[\s\S]*\$0\.1234/)
})

test("private trial renders model and owner input as inert text with only local, unique link targets", () => {
  const injection = `</title><script>alert('x')</script><img src="a" onerror="x">&</details>`
  const $ = load(feedTrialHtml({ ...report(injection), costUsd: null }))
  assert.equal($("script,iframe,img,object,link,form,input,button,[src],[onerror]").length, 0)
  assert.doesNotMatch($("style").text(), /url\(|@import/)
  for (const selector of ["h1", ".caption", "li", ".scenes p", "article dd", "aside dd", "aside p", ".return p"]) {
    assert.equal($(selector).first().text(), injection)
  }
  assert.equal($("footer dd").eq(2).text(), injection)
  assert.equal($("footer dd").last().text(), "უცნობია")
  $("a").each((_, element) => {
    const href = $(element).attr("href")!
    assert.match(href, /^#[a-z0-9-]+$/)
    assert.equal($(`[id="${href.slice(1)}"]`).length, 1)
  })
})
