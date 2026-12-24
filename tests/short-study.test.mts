import assert from "node:assert/strict"
import { once } from "node:events"
import { PassThrough } from "node:stream"
import { createElement, Suspense, type ReactNode } from "react"
import { renderToPipeableStream } from "react-dom/server"
import { assembleStreamedHtml } from "../src/infrastructure/web/streamed-html"
import test from "node:test"
import { load } from "cheerio"
import { groundSwitchPrices, mergeSwitchPrices, validateSwitchPrices } from "../src/blueprints/social/brand-discovery/price-switch"
import type { PriceRecord } from "../src/blueprints/social/brand-discovery/commercial"
import { adviseBuyers, adviseMarket, adviseSample, applyEdit, groundMarket, siteConditions, validateBuyers, validateSample, withoutCaveats } from "../src/blueprints/social/study/model"
import { upcomingDates } from "../src/application/short-study/steps"
import { usageCost } from "../src/application/admin-console/prices"
import { captureBrandWebsite } from "../src/infrastructure/web/website-discovery"
import { priceExcerpt, switchOptions } from "../src/infrastructure/web/price-switch"
import { createBrandReasoner, withoutCitations, type BrandModelRun } from "../src/infrastructure/models/brand-reasoning"
import { studyModel } from "../src/infrastructure/models/runtime-policy"
import { siteHost } from "../src/lib/brand/claims"
import { buyers, edit, market, sample, visited } from "./short-study-fixture"

test("the strongest model works only on the strategy and the post", () => {
  const stages = ["reading", "market", "buyers", "strategy", "post", "editor"] as const
  assert.deepEqual(stages.filter(s => studyModel(s, {}).model === "gpt-6.3-astra"), ["strategy", "post"])
  assert.deepEqual(new Set(stages.filter(s => studyModel(s, {}).model === "gpt-6.2-sol")).size, 4)
  // The server's paid-plan models never leak into the free study.
  assert.equal(studyModel("buyers", { OPENAI_BRAND_MODEL: "gpt-6.3-astra", OPENAI_PLANNING_MODEL: "gpt-6.3-astra" }).model, "gpt-6.2-sol")
  assert.equal(studyModel("post", { OPENAI_STUDY_HARD_MODEL: "gpt-6.2-sol" }).model, "gpt-6.2-sol")
})

test("a competitor counts only when the search visited its site", () => {
  const found = groundMarket(market, visited, "https://workshop.ge/")
  assert.deepEqual(found.competitors.map(c => c.name), ["Second Life"])
  assert.deepEqual(found.social, ["https://www.facebook.com/workshop.ge"])
  assert.equal(found.patterns.length, 1)
  assert.deepEqual(groundMarket(market, visited, "https://secondlife.ge/").competitors, [])
  assert.deepEqual(groundMarket(market, [], "").competitors, [])
})

test("searches are limited, counted in the ledger and never repeated for a repair", async () => {
  const bodies: Record<string, unknown>[] = [], runs: BrandModelRun[] = []
  const reason = createBrandReasoner(async run => { runs.push(run) }, { apiKey: "unused", model: "gpt-6.2-sol", fetch: async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)))
    return Response.json({ status: "completed", usage: { input_tokens: 1000, output_tokens: 100 }, output: [
      ...(bodies.length === 1 ? [{ type: "web_search_call", action: { type: "search", sources: [{ url: "https://a.ge/x" }] } }, { type: "web_search_call", action: { type: "search" } }] : []),
      { type: "message", content: [{ type: "output_text", text: JSON.stringify({ ok: bodies.length === 1 ? "no" : "yes" }), annotations: [{ type: "url_citation", url: "https://b.ge/" }] }] }] })
  } })
  const seen: (readonly string[])[] = []
  const value = await reason<{ ok: string }>({ step: "study_market", version: "t", prompt: "p", input: {}, search: { maxCalls: 4, country: "GE" },
    schema: { type: "object", additionalProperties: false, required: ["ok"], properties: { ok: { type: "string" } } },
    ground: (v, urls) => { seen.push(urls); return v }, validate: v => (v as { ok: string }).ok === "yes" ? [] : ["again"] })
  assert.equal(value.ok, "yes")
  assert.equal(bodies[0]!.max_tool_calls, 4)
  assert.equal((bodies[0]!.tools as { type: string }[])[0]!.type, "web_search")
  assert.equal("tools" in bodies[1]!, false)
  assert.deepEqual(seen, [["https://a.ge/x", "https://b.ge/"], ["https://a.ge/x", "https://b.ge/"]])
  assert.deepEqual(runs.map(r => (r.usage as { web_search_calls?: number }).web_search_calls), [2, undefined])
  const tokens = { model: "gpt-6.2-sol", day: "2026-12-24", long: false, input: 1000, cached: 0, cacheWrite: 0, output: 100, seconds: 0 }
  assert.equal((usageCost({ ...tokens, searches: 2 })! - usageCost(tokens)!).toFixed(4), "0.0200")
})

test("the owner never reads what we failed to learn", () => {
  const input = { offerKeys: ["o1"], priceIds: ["p1"] }
  assert.deepEqual(validateBuyers(buyers, input), [])
  const bad = structuredClone(buyers)
  bad.buyers[0]!.answer = "რამდენიმე ბრენდის საერთო ფასი უცნობია."
  assert.match(validateBuyers(bad, input).join(" "), /not known/)
  bad.buyers[0]!.answer = "ფოტოს გაგზავნით წინასწარ"
  assert.match(validateBuyers(bad, input).join(" "), /Finish the sentence in answer/)
  bad.buyers[0]!.priceIds = ["p9"]
  assert.match(validateBuyers(bad, input).join(" "), /priceIds/)
})

test("the post fits its channel and the editor cannot drop a part of the study", () => {
  assert.deepEqual(validateSample(sample, ["facebook"]), [])
  assert.match(validateSample(sample, ["instagram"]).join(), /supplied channels/)
  assert.match(validateSample({ ...sample, post: { ...sample.post, channel: "instagram", format: "text" } }, ["instagram"]).join(), /Instagram/)
  assert.match(validateSample({ ...sample, post: { ...sample.post, format: "carousel" } }, ["facebook"]).join(), /3–6/)
  assert.match(validateSample({ ...sample, chosen: 3 }, ["facebook"]).join(), /chosen/)
  const edited = applyEdit(buyers, sample, edit)
  assert.match(edited!.sample.post.caption, /მხოლოდ ძაფი/)
  assert.equal(edited!.sample.post.channel, "facebook")
  assert.deepEqual(edited!.buyers.buyers[0]!.offerKeys, ["o1"])
  assert.equal(applyEdit(buyers, sample, { ...edit, buyers: edit.buyers.slice(1) }), null)
  const labelled = applyEdit(buyers, sample, { ...edit, post: { ...edit.post, caption: "ამ გამოგონილ ამბავში ნაკეცი დარჩა." }, ideas: edit.ideas.map((idea, i) => i ? idea : { ...idea, idea: "გამოგონილ სახელოსნოში ნაკეცს ტოვებენ." }) })
  assert.equal(labelled!.sample.post.caption, sample.post.caption)
  assert.equal(labelled!.sample.ideas[0]!.idea, sample.ideas[0]!.idea)
})

test("the next two weeks are counted from the actual day", () => {
  const dates = upcomingDates(new Date("2026-12-24T08:00:00Z"))
  assert.ok(dates.some(d => d.date === "2027-01-01"))
  assert.ok(dates.every(d => d.date >= "2026-12-24" && d.date <= "2027-01-07"))
})

// The page shows one price. The others live in its own script, like on unda.pro.
const pricing = `<!doctype html><title>UNDA</title><main><section id="pricing"><h2>ტარიფები</h2><div class="calculator">
  <label><input type="radio" name="b" value="solo" checked><span>1</span></label><label><input type="radio" name="b" value="studio"><span>2–3</span></label>
  <label><input type="radio" name="p" value="month" checked><span>ყოველთვიურად</span></label><label><input type="radio" name="p" value="year"><span>ყოველწლიურად</span></label>
  <div class="quote" aria-live="polite"><p id="plan">Single · 1 ბრენდი</p><strong>249 ₾</strong><span class="period">თვეში</span></div></div></section></main>
  <script src="https://cdn.other.com/x.js"></script><script src="/assets/main.js"></script>`
const script = `const x=249249;const rates={solo:['Single · 1 ბრენდი',249,2490],studio:['Manager · 3 ბრენდამდე',599,5990],custom:['10-ზე მეტი ბრენდი']};`
test("prices behind a plan switch are read from the site's own script without running it", async () => {
  const requested: string[] = []
  const pages = await captureBrandWebsite("https://unda.example.com/", { resolveAddresses: async () => ["93.184.216.34"], fetchPage: async input => {
    requested.push(String(input))
    if (String(input).endsWith("/assets/main.js")) return new Response(script, { headers: { "content-type": "text/javascript" } })
    return new Response(pricing, { headers: { "content-type": "text/html; charset=utf-8" } })
  } })
  const found = pages[0]!.priceSwitch
  assert.ok(found)
  assert.ok(!requested.some(url => url.includes("other.com")))
  assert.deepEqual(found.options, ["1", "2–3", "ყოველთვიურად", "ყოველწლიურად"])
  assert.match(found.excerpt, /Manager · 3 ბრენდამდე',599,5990/)
  const displayed: PriceRecord[] = pages[0]!.prices!.map((p, i) => ({ ...p, id: "p" + (i + 1), url: found.url, capturedAt: "2026-12-24T08:00:00Z" }))
  assert.equal(displayed[0]!.amount, "249")
  const read = { prices: [["Single · 1 ბრენდი", "249", "month"], ["Single · 1 ბრენდი", "2490", "year"], ["Manager · 3 ბრენდამდე", "599", "month"], ["Manager · 3 ბრენდამდე", "5990", "year"]]
    .map(([name, amount, period]) => ({ name: name!, amount: amount!, period: period as "month" | "year" })) }
  assert.deepEqual(validateSwitchPrices(read, found, displayed), [])
  const all = mergeSwitchPrices(displayed, read, found)
  assert.deepEqual(all.map(p => [p.id, p.name, p.amount, p.currency]), [["p1", "Single · 1 ბრენდი · თვეში", "249", "GEL"], ["p2", "Single · 1 ბრენდი · წელიწადში", "2490", "GEL"],
    ["p3", "Manager · 3 ბრენდამდე · თვეში", "599", "GEL"], ["p4", "Manager · 3 ბრენდამდე · წელიწადში", "5990", "GEL"]])
  // The second real run lost four plans because the model copied the displayed name with its period.
  const renamed = { prices: read.prices.map((row, i) => ({ ...row, name: i % 2 ? row.name.replace(" · ", " - ") : row.name + (row.period === "month" ? " · თვეში" : " · წელიწადში") })) }
  assert.deepEqual(groundSwitchPrices(renamed, found), read)
  assert.deepEqual(groundSwitchPrices({ prices: [...read.prices, { name: "Agency", amount: "1", period: "month" }, { name: "Manager · 3 ბრენდამდე", amount: "600", period: "month" }] }, found), read)
  assert.match(validateSwitchPrices({ prices: [{ name: "Manager · 3 ბრენდამდე", amount: "600", period: "month" }] }, found, displayed).join(), /amounts written/)
  assert.match(validateSwitchPrices({ prices: [{ name: "Single · 1 ბრენდი", amount: "249", period: "year" }] }, found, displayed).join(), /displayed price/)
})
test("an ordinary page has no plan switch and an unrelated number is not a price list", () => {
  assert.deepEqual(switchOptions(load("<main><input type=radio><p>249 ₾</p></main>")), [])
  assert.equal(priceExcerpt("var timeout=249;", [{ name: "x", amount: "249", currency: "GEL", kind: "listed", evidence: "" }]), null)
})

test("only a domain that belongs to one business identifies a brand", () => {
  assert.equal(siteHost("https://www.UNDA.pro/social"), "unda.pro")
  assert.equal(siteHost("https://linktr.ee/"), "")
  assert.equal(siteHost(""), "")
})

// Both faults come from the first run of the study on unda.pro with real models.
test("source links that the search leaves in the text never reach the owner", () => {
  assert.deepEqual(withoutCitations({ price: null, url: "https://wakeup.ge/ka/services/smm?utm_source=openai", list: [
    "ადგენს ყოველთვიურ ანგარიშს. ([cloudnet.ge](https://cloudnet.ge/smm/))", "რილსებს. ([wakeup.ge](https://wakeup.ge/ka/services/smm?utm_source=openai)) მეორე.", "[Cloudnet](https://cloudnet.ge/) ყიდის.", "უბრალო (ტექსტი) [ასეც]."] }),
  { price: null, url: "https://wakeup.ge/ka/services/smm", list: ["ადგენს ყოველთვიურ ანგარიშს.", "რილსებს. მეორე.", "Cloudnet ყიდის.", "უბრალო (ტექსტი) [ასეც]."] })
  assert.equal(withoutCitations("https://a.ge/?utm_source=openai&x=1"), "https://a.ge/?x=1")
})
test("a promise on the site and an advertising caption are noticed", () => {
  const conditions = siteConditions(["UNDA Social\nთანხის დაბრუნების 30-დღიანი გარანტია\nთავში დაბრუნება\nპირველი რეალური გადახდიდან 30 დღის განმავლობაში შეგიძლიათ მისი სრული საფასური დაიბრუნოთ.\nთანხის დაბრუნების 30-დღიანი გარანტია"])
  assert.equal(conditions.length, 2)
  assert.equal(adviseBuyers(buyers, conditions).length, 1)
  assert.equal(adviseBuyers({ ...buyers, difference: "30 დღეში თანხას აბრუნებ. გარანტია პირველ გადახდაზე მოქმედებს." }, conditions).length, 0)
  assert.equal(adviseBuyers(buyers, []).length, 0)
  const said = (caption: string, brand = "UNDA Social", site = "https://unda.pro/") => adviseSample({ ...sample, post: { ...sample.post, caption } }, brand, site).length
  assert.equal(said("UNDA Social-ის გუნდი კვირის გეგმაში წერს, ვისთვისაა პოსტი."), 1)
  assert.equal(said("ყველაფერი უნდა-ს ბრალია."), 0)
  assert.equal(said("წარმოიდგინეთ: პარასკევია და UNDA მუშაობს."), 2)
  assert.equal(said("კარი B&B (ძველი) სახლის უკან იყო.", "B&B (ძველი)", ""), 1)
  assert.equal(adviseSample(sample, "Workshop", "").length, 0)
})
test("advice is given once and the first answer survives a worse second one", async () => {
  const run = async (answers: (string | number)[]) => {
    let calls = 0
    const reason = createBrandReasoner(async () => {}, { apiKey: "unused", model: "gpt-6.2-sol", sleep: async () => {}, fetch: async () => {
      const answer = answers[calls++]!
      return typeof answer === "number" ? new Response("{}", { status: answer }) :
        Response.json({ status: "completed", usage: {}, output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({ text: answer }) }] }] })
    } })
    const value = await reason<{ text: string }>({ step: "study_post", version: "t", prompt: "p", input: {},
      schema: { type: "object", additionalProperties: false, required: ["text"], properties: { text: { type: "string" } } },
      validate: v => (v as { text: string }).text === "broken" ? ["broken"] : [], advise: v => (v as { text: string }).text.startsWith("ad") ? ["not an ad"] : [] })
    return [value.text, calls]
  }
  assert.deepEqual(await run(["story"]), ["story", 1])
  assert.deepEqual(await run(["ad", "story"]), ["story", 2])
  assert.deepEqual(await run(["ad", "ad again"]), ["ad again", 2])
  assert.deepEqual(await run(["ad", "broken"]), ["ad", 2])
  assert.deepEqual(await run(["ad", 400]), ["ad", 2])
  assert.deepEqual(await run(["broken", "ad"]), ["ad", 2])
  // A repair that is needed anyway carries the advice too.
  const asked: string[] = []
  const reason = createBrandReasoner(async () => {}, { apiKey: "unused", model: "gpt-6.2-sol", fetch: async (_url, init) => {
    asked.push(JSON.parse(String(init?.body)).input)
    return Response.json({ status: "completed", usage: {}, output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({ text: asked.length === 1 ? "x" : "y" }) }] }] })
  } })
  await reason({ step: "study_buyers", version: "t", prompt: "p", input: {}, schema: { type: "object", additionalProperties: false, required: ["text"], properties: { text: { type: "string" } } },
    validate: v => (v as { text: string }).text === "x" ? ["Finish the sentence in answer."] : [], advise: () => ["Use the guarantee."] })
  assert.match(asked[1]!, /Finish the sentence in answer/)
  assert.match(asked[1]!, /Use the guarantee/)
})

// rodo.ge sends its home page in parts, and the first study of it saw 18 characters.
test("a page that React sends in parts is read whole, in order and without its placeholders", async () => {
  const later = <T,>(value: T, ms: number) => new Promise<T>(done => setTimeout(done, ms, value))
  const Part = async ({ ms, body }: { ms: number; body: ReactNode }) => createElement("section", null, await later(body, ms))
  const wait = (label: string, child: ReactNode) => createElement(Suspense, { fallback: createElement("p", null, label) }, child)
  const page = createElement("html", null, createElement("head", null, createElement("title", null, "Rodo")), createElement("body", null, createElement("main", null,
    wait("იტვირთება მთავარი", createElement(Part, { ms: 15, body: [createElement("h1", { key: 1 }, "სასოფლო ტექნიკა და ნაწილები"),
      wait("იტვირთება ფასი", createElement(Part, { ms: 30, body: createElement("p", null, "მოტობლოკი Buffalo 177FL ღირს 1599 ₾") }))] })),
    createElement("p", { hidden: true }, "ფარული ტექსტი"), createElement("p", null, "ბოლო აბზაცი გვერდის ბოლოში"))))
  const { pipe } = renderToPipeableStream(page, { progressiveChunkSize: 1 })
  const chunks: Buffer[] = [], sink = new PassThrough().on("data", chunk => { chunks.push(chunk) })
  pipe(sink); await once(sink, "end")
  const html = Buffer.concat(chunks)
  assert.match(html.toString(), /hidden id="S:/)
  const text = load(assembleStreamedHtml(html))
  assert.equal(text("main").text(), "სასოფლო ტექნიკა და ნაწილებიმოტობლოკი Buffalo 177FL ღირს 1599 ₾ფარული ტექსტიბოლო აბზაცი გვერდის ბოლოში")
  const pages = await captureBrandWebsite("https://rodo.example.com/", { resolveAddresses: async () => ["93.184.216.34"], fetchPage: async () => new Response(html, { headers: { "content-type": "text/html" } }) })
  assert.match(pages[0]!.text, /Buffalo 177FL ღირს 1599 ₾[^]*ბოლო აბზაცი/)
  assert.doesNotMatch(pages[0]!.text, /იტვირთება|ფარული/)
  const ordinary = Buffer.from('<main><p>ჩვეულებრივი</p></main>')
  assert.equal(assembleStreamedHtml(ordinary), ordinary)
})
test("delivery, warranty and returns pages are read next to the offers, and never instead of them", async () => {
  const links = ["/products/a|მოტობლოკი A 2 წლიანი გარანტიით 900 ₾", "/products/b|მოტობლოკი B", "/services|მომსახურება", "/about|ჩვენ შესახებ", "/info/warranty|გარანტია და სერვისი", "/info/returns|დაბრუნება", "/info/delivery|მიწოდება და გადახდა", "/privacy|კონფიდენციალურობა"]
  const asked: string[] = []
  const pages = await captureBrandWebsite("https://shop.example.com/", { resolveAddresses: async () => ["93.184.216.34"], fetchPage: async input => {
    const path = new URL(String(input)).pathname; asked.push(path)
    return new Response("<title>" + path + "</title><main><h1>გვერდი " + path + "</h1>" + (path === "/" ? links.map(l => '<li><a href="' + l.split("|")[0] + '">' + l.split("|")[1] + "</a></li>").join("") :
      path === "/info/delivery" ? "<p>უფასო მიწოდება 300 ₾-დან საქართველოს ყველა დასახლებულ პუნქტში.</p><p>ხელმისაწვდომია ბარათით გადახდა და განვადება.</p>" : path === "/info/warranty" ? "<p>ნაკლიან ნივთზე გარანტია ორი წელი მოქმედებს.</p>" : "") + "</main>", { headers: { "content-type": "text/html" } })
  } })
  assert.deepEqual(asked.slice(0, 8).sort(), ["/", "/about", "/info/delivery", "/info/returns", "/info/warranty", "/products/a", "/products/b", "/services"])
  const conditions = siteConditions(pages.map(p => p.text))
  assert.match(conditions.join("\n"), /გარანტია ორი წელი[^]*300 ₾-დან[^]*განვადება/)
})
test("remarks about our own reading stay out of the report", () => {
  assert.equal(withoutCaveats("კატალოგში ცალკე ჩანს საბურავები, თუმცა ამ მიმართულებების სიღრმე მოცემული გვერდებიდან არ იკითხება. მაღაზია ონლაინ მუშაობს."), "კატალოგში ცალკე ჩანს საბურავები. მაღაზია ონლაინ მუშაობს.")
  assert.equal(adviseMarket({ competitors: [{ contrast: "შენ მიერ მოწოდებულ AMUR 170GS-ის ამონაწერში დახვნის ზომები არ ჩანს." }] }).length, 1)
  assert.equal(adviseMarket({ competitors: [{ contrast: "შენ მიწოდებას 300 ₾-დან უფასოდ სთავაზობ, ის კი მხოლოდ თბილისში." }] }).length, 0)
  assert.equal(withoutCaveats("თუ გუთანიც სჭირდება, ცალკე ამოწმებს. 2026 წლის 24 დეკემბერს AMUR 170GS კატალოგში 975 ₾-ად იყო მითითებული."), "თუ გუთანიც სჭირდება, ცალკე ამოწმებს.")
  assert.equal(withoutCaveats("ერთი გავლით 1.5 მეტრს ამუშავებს. აქცია 2027 წლის 7 იანვრამდე მოქმედებს."), "ერთი გავლით 1.5 მეტრს ამუშავებს. აქცია 2027 წლის 7 იანვრამდე მოქმედებს.")
  const dated = { ...buyers, buyers: buyers.buyers.map(b => ({ ...b, answer: "ეს იმ დღის ფასია და არა მიმდინარე შეთავაზება." })) }
  assert.match(adviseBuyers(dated, []).join(), /dates of prices/)
})
