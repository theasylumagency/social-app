// Run with node --import tsx --test tests/overview-graphite.test.mts
// All data below are synthetic. No cabinet session, network, or browser is used.
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { after, afterEach, test } from "node:test"
import { JSDOM } from "jsdom"
import { act, createElement, type ComponentProps } from "react"
import type { Root } from "react-dom/client"

const dom = new JSDOM('<main id="root"></main>', {url:"https://cabinet.invalid/cabinet", pretendToBeVisual:true})
const { window } = dom
const { document } = window
Object.assign(globalThis, {
  window, document, self:window, location:window.location,
  HTMLElement:window.HTMLElement, Element:window.Element, Node:window.Node,
  FormData:window.FormData, IS_REACT_ACT_ENVIRONMENT:true,
})
const require = createRequire(import.meta.url)
require.extensions[".css"] = () => {} // styles are evaluated separately from DOM behavior
const { createRoot } = await import("react-dom/client")
const { Overview }: typeof import("../src/app/cabinet/overview") = require("../src/app/cabinet/overview.tsx")
type Props = ComponentProps<typeof Overview>
const defaults: Props = {
  brandId:"sample", brandName:"Sample Brand", accounts:["facebook","instagram"],
  last:"2026-12-23", initial:{from:"2026-12-17",to:"2026-12-23"}, details:true,
}
const channels = ["facebook","instagram"] as const
function report() {
  return {status:"ready", series:channels.map((channel,i) => ({
    channel, currentFollowers:i ? 200 : 100,
    points:Array.from({length:60},(_,offset) => {
      const date = new Date(Date.UTC(2026,11,23-offset)).toISOString().slice(0,10)
      const recent = offset < 7
      return {date, posts:i, followers:i ? -1 : 2, engagement:recent ? 3 : 6,
        views:recent ? (i ? 30 : 50) : (i ? 10 : 40)}
    })
  }))}
}
const calls: {url:URL, init:RequestInit}[] = []
let reply: () => Promise<Response> = async () => Response.json(report())
globalThis.fetch = async (input,init={}) => {
  const url = new URL(input instanceof Request ? input.url : String(input), window.location.href)
  calls.push({url,init})
  return reply()
}
let root: Root | undefined
async function mount(props:Partial<Props>={}) {
  root = createRoot(document.querySelector("#root")!)
  await act(async () => root!.render(createElement(Overview,{...defaults,...props})))
}
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  reply = async () => Response.json(report())
  const requests = calls.splice(0)
  for (const {url,init} of requests) {
    assert.equal(url.origin,window.location.origin)
    if(url.pathname==="/cabinet/brand") {
      assert.ok(init.body instanceof window.FormData)
      assert.equal(init.body.get("action"),"ga.report")
      assert.equal(init.body.get("id"),"sample")
    } else {
      assert.equal(url.pathname,"/cabinet/metrics")
      assert.equal(url.searchParams.get("brand"),"sample")
    }
    assert.equal(init.method,"POST")
    assert.equal(init.cache,"no-store")
  }
})
after(() => window.close())
function one<T extends HTMLElement = HTMLElement>(selector:string):T {
  const element = document.querySelector<T>(selector)
  assert.ok(element,"Missing element "+selector)
  return element
}
function button(text:string) {
  const result = Array.from(document.querySelectorAll("button")).find(b =>
    b.textContent.trim().includes(text) || b.getAttribute("aria-label")===text)
  assert.ok(result,"Missing button "+text)
  return result
}
async function click(node:HTMLElement) {
  await act(async () => node.click())
}
function checkLink(tab:string,from:string,to:string) {
  const link = one<HTMLAnchorElement>('a[href*="tab='+tab+'"][href*="from="]')
  const params = new URL(link.href).searchParams
  assert.equal(params.get("from"),from)
  assert.equal(params.get("to"),to)
}

test("paid overview receives the graphite class and keeps its action slot",async () => {
  await mount({details:false,children:createElement("span",{id:"action-slot"},"pending")})
  one(".ov-graphite")
  assert.match(one("h1").textContent,/მიმოხილვა/)
  assert.equal(one("#action-slot").textContent,"pending")
  assert.equal(document.querySelector(".ov-breakdown"),null)
  checkLink("results","2026-12-17","2026-12-23")
})

test("overview shows a complete comparison while chart controls stay in results",async()=>{
  await mount({details:false})
  assert.match(one(".ub-metrics").textContent,/ნახვები.*560.*წინა პერიოდში.*350/)
  assert.equal(document.querySelector(".ov-stats,.ov-plot,.ov-dates,.ov-breakdown"),null)
  checkLink("results","2026-12-17","2026-12-23")
})

test("partial reports never turn into a fabricated zero or a complete comparison",async()=>{
  const partial = report()
  partial.series[0]!.points.splice(3,1)
  reply = async()=>Response.json(partial)
  await mount({details:false})
  assert.doesNotMatch(one(".ub-metrics").textContent,/ნახვები|წინა პერიოდში/)
  assert.match(one(".ub-metrics").textContent,/გამომწერები ახლა.*300/)
})

test("an unavailable report can be retried while reading a briefing",async()=>{
  reply = async()=>new Response(null,{status:503})
  await mount({details:false,children:createElement("span",{id:"brief"},"ჩანაწერი")})
  assert.ok(one("#brief"))
  reply = async()=>Response.json(report())
  await click(button("სცადე თავიდან"))
  assert.match(one(".ub-metrics").textContent,/560/)
  assert.ok(one("#brief"))
})

test("no brand offers setup without requesting analytics",async () => {
  await mount({details:false,brandId:"",brandName:"",accounts:[]})
  one('.ov-graphite .ov-empty.ov-setup a[href*="tab=brand"]')
  assert.equal(document.querySelector(".ov-stats,.ov-plot,.ov-dates,.ov-bottom"),null)
  assert.equal(calls.length,0)
  assert.equal(document.querySelector('a[href*="tab=results"]'),null)
})

test("disconnected brand offers connections without requesting analytics",async () => {
  await mount({details:false,accounts:[],children:createElement("h2",null,"გეგმა")})
  one('.ov-graphite .ub-connect a[href*="tab=connections"]')
  assert.ok(document.body.textContent.indexOf("გეგმა")<document.body.textContent.indexOf("ანგარიშის დაკავშირება"))
  assert.equal(document.querySelector(".ov-setup,.cab-button"),null)
  assert.equal(document.querySelector(".ov-stats,.ov-plot,.ov-dates,.ov-bottom"),null)
  assert.equal(calls.length,0)
  assert.match(document.body.textContent,/Sample Brand/)
})

test("GA-only brand still has website data and date controls without a social chart",async () => {
  reply = async () => Response.json({partial:false,social:10,sessions:39,engaged:19,leads:2,purchases:0})
  await mount({accounts:[],gaHost:"example.invalid"})
  one(".ov-setup")
  one(".ov-dates")
  assert.equal(document.querySelector(".ov-stats,.ov-plot"),null)
  assert.match(one(".ga-values").textContent,/39/)
  await click(button("1 დღე"))
  assert.deepEqual(calls.map(c=>c.url.pathname),["/cabinet/brand","/cabinet/brand"])
  assert.equal((calls[1]!.init.body as FormData).get("from"),"2026-12-23")
})

test("a connected brand with unavailable metrics keeps dashes and its period picker",async () => {
  reply = async () => Response.json({status:"ready",series:[]})
  await mount()
  assert.equal(document.querySelector(".ov-setup"),null)
  assert.equal(document.querySelectorAll(".ov-stats button").length,4)
  for(const value of document.querySelectorAll(".ov-stats strong")) assert.equal(value.textContent,"—")
  one(".ov-dates")
  one(".ov-empty")
})

test("loaded data aggregate two channels and compare seven days against the prior seven",async () => {
  await mount()
  assert.equal(calls.length,1)
  assert.equal(button("ნახვები").getAttribute("aria-pressed"),"true")
  assert.match(button("ნახვები").textContent,/560/)
  assert.match(button("ნახვები").textContent,/350/)
  assert.match(button("ნახვები").textContent,/60\s*%/)
  assert.match(button("ჩართულობა").textContent,/42/)
  assert.match(button("გამომწერთა ცვლილება").textContent,/\+7/)
  assert.match(button("გამომწერთა ცვლილება").textContent,/300/)
  assert.equal(document.querySelectorAll(".ov-bin").length,7)
  const bin = one(".ov-bin")
  await click(bin)
  assert.equal(bin.getAttribute("aria-pressed"),"true")
  assert.match(one(".ov-insight").textContent,/17 დეკ.*80.*10 დეკ.*50/)
  assert.deepEqual(Array.from(document.querySelectorAll(".ov-reading b"),el=>el.textContent),["80","50"])
  await act(async () => { bin.dispatchEvent(new window.KeyboardEvent("keydown",{key:"Escape",bubbles:true})) })
  assert.equal(bin.getAttribute("aria-pressed"),"false")
  assert.equal(document.querySelector(".ov-reading"),null)
})

test("chart mode switch maintains missing days as gaps and never substitutes zero",async () => {
  const partial = report()
  partial.series[0]!.points.splice(3,1)
  reply = async () => Response.json(partial)
  await mount()
  assert.equal(button("ნახვები").querySelector("strong")!.textContent,"—")
  await click(button("ხაზოვანი გრაფიკი"))
  const path = one(".ov-traces path:not(.old)").getAttribute("d")!
  assert.equal(path.match(/M/g)?.length,2)
  assert.doesNotMatch(path,/NaN|Infinity/)
  assert.equal(document.querySelectorAll(".ov-dot:not(.old)").length,6)
  await click(button("სვეტოვანი გრაფიკი"))
  assert.equal(document.querySelector(".ov-traces"),null)
  assert.equal(document.querySelectorAll(".ov-column:not(.old) i").length,1)
  assert.equal(document.querySelectorAll(".ov-column.old b").length,7)
  assert.equal(calls.length,1)
})

test("all four metrics drive the plotted series without refetching",async () => {
  await mount()
  for (const [label,heading,expected] of [
    ["ჩართულობა","ჩართულობა",/17 დეკ.*6.*10 დეკ.*12/],
    ["გამომწერთა ცვლილება","გამომწერ",/17 დეკ.*\+1.*10 დეკ.*\+1/],
    ["გამოქვეყნებული პოსტები","პოსტ",/17 დეკ.*1.*10 დეკ.*1/],
    ["ნახვები","ნახვები",/17 დეკ.*80.*10 დეკ.*50/],
  ] as const) {
    await click(button(label))
    assert.equal(button(label).getAttribute("aria-pressed"),"true")
    assert.ok(one(".ov-report h2").textContent.includes(heading))
    assert.match(one(".ov-bin").getAttribute("aria-label")!,expected)
  }
  assert.equal(calls.length,1)
})

test("1/30/7-day controls keep full UTC boundaries and update the detail link",async () => {
  await mount()
  for (const [preset,start] of [[1,"2026-12-23"],[30,"2026-11-24"],[7,"2026-12-17"]] as const) {
    await click(button(preset+" დღე"))
    assert.equal(button(preset+" დღე").getAttribute("aria-pressed"),"true")
    if(preset===1) {
      assert.equal(document.querySelector(".ov-chart-switch,.ov-traces"),null)
      assert.equal(document.querySelectorAll(".ov-column").length,2)
    }
    checkLink("overview",start,"2026-12-23")
  }
  assert.equal(calls.length,1)
})

test("calendar rejects reversed and excessive ranges and accepts a valid historical range",async () => {
  await mount()
  await click(button("კალენდარი"))
  const start = one<HTMLInputElement>('input[name="start"]')
  const end = one<HTMLInputElement>('input[name="end"]')
  assert.equal(start.value,"2026-12-17")
  assert.equal(end.max,"2026-12-23")
  async function submit(a:string,b:string) {
    start.value = a
    end.value = b
    await click(one('form button[type="submit"]'))
  }
  await submit("2026-12-13","2026-12-12")
  one('form [role="alert"]')
  await submit("2026-08-01","2026-12-12")
  assert.match(one('form [role="alert"]').textContent,/90/)
  assert.equal(calls.length,1)
  await submit("2026-12-10","2026-12-12")
  assert.equal(document.querySelector('input[name="start"]'),null)
  assert.equal(calls.length,2)
  assert.equal(calls[1]!.url.searchParams.get("from"),"2026-12-10")
  assert.equal(calls[1]!.url.searchParams.get("to"),"2026-12-12")
  assert.match(button("ნახვები").textContent,/150/)
  checkLink("overview","2026-12-10","2026-12-12")
})

test("a failed load can be retried without leaving the results",async () => {
  reply = async () => new Response(null,{status:503})
  await mount()
  reply = async () => Response.json(report())
  await click(button("სცადე თავიდან"))
  assert.equal(calls.length,2)
  assert.match(button("ნახვები").textContent,/560/)
})

test("results retain the chart and display daily comparisons by network",async () => {
  await mount({details:true})
  assert.ok(one(".ov-graphite .ov-traces"))
  assert.ok(one(".ov-chart-switch"))
  assert.match(one("h1").textContent,/შედეგები/)
  const groups = document.querySelectorAll(".ov-breakdown details")
  assert.equal(groups.length,2)
  assert.match(groups[0]!.querySelector("summary")!.textContent,/Facebook.*350/)
  assert.match(groups[1]!.querySelector("summary")!.textContent,/Instagram.*210/)
  assert.equal(groups[0]!.querySelectorAll("tbody tr").length,7)
  const firstRow = () => Array.from(groups[0]!.querySelectorAll("tbody tr:first-child td"),td=>td.textContent)
  assert.deepEqual(firstRow(),["50","40"])
  await click(button("ჩართულობა"))
  assert.deepEqual(firstRow(),["3","6"])
  checkLink("overview","2026-12-17","2026-12-23")
})
