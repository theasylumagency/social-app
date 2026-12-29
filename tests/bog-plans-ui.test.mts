import test from "node:test"
import assert from "node:assert/strict"
import { JSDOM } from "jsdom"
import { act, createElement, type ComponentProps } from "react"
import { renderToString } from "react-dom/server"
import { BogPlans } from "../src/app/cabinet/bog-plans"
import { bankSelection, planOptions } from "../src/lib/billing/plan-prices"

const choices = planOptions(100, 1, null, Date.now())
const props: ComponentProps<typeof BogPlans> = {
  actor: "actor", choices, brand:"RODO", period:"month", extra:1,
  plan:"studio", issue:"", active:null, pending:null, discount:true,
}

function render(overrides: Partial<typeof props> = {}) {
  const element = createElement(BogPlans, {...props, ...overrides})
  const dom = new JSDOM('<main>'+renderToString(element)+'</main>',{url:"https://app.unda.pro/cabinet?tab=subscription"})
  const doc = dom.window.document
  const values = () => Object.fromEntries(new dom.window.FormData(doc.querySelector("form")!))
  const line = (selector: string) => doc.querySelector(selector)?.textContent?.replaceAll("\u00a0", " ")
  return {element, window:dom.window, doc, values, line}
}

test("the one-time quote is correct before hydration, and every selection has a working GET fallback", () => {
  const {doc, values, line, window} = render()
  try {
    assert.equal(doc.querySelectorAll("form").length, 1)
    assert.equal(doc.querySelector("form")?.method,"post")
    assert.equal(doc.querySelector("form")?.getAttribute("action"),"/sandbox/pay")
    assert.deepEqual(values(), {kind:"bank",actor:"actor",plan:"studio",period:"month",extra:"1",amount:"899",current:""})
    assert.deepEqual(bankSelection(new window.FormData(doc.querySelector("form")!),"actor"), {
      plan:"studio",period:"month",extra:1,amount:899,current:"",
    })
    assert.equal(bankSelection(new window.FormData(doc.querySelector("form")!),"other"),null)
    assert.equal(line(".bp-total strong"),"8,99 ₾")
    assert.equal(line(".bp-discount s"),"899 ₾")
    assert.equal(line("button"),"გადახდა")
    assert.match(line("header")!,/RODO/)
    assert.match(line(".bp-summary")!, /800 კრედიტი/)
    assert.match(line(".bp-invoice")!, /ერთჯერადად/)
    assert.doesNotMatch(line("main")!,/Flitt|სატესტო|უფასო|BOG|ფასის ნახვა/i)
    assert.equal(doc.querySelectorAll(".bp-quantity a").length,7)
    assert.equal(doc.querySelector<HTMLAnchorElement>('.bp-quantity a[aria-label="5 ბრენდი"]')?.search,
      "?tab=subscription&plan=studio&period=month&extra=2")
  } finally { window.close() }
})

test("switching quantity, period and plan keeps the visible amount and the submitted quote together", async t => {
  const {doc, values, line, window, element} = render({plan:"solo", extra:0})
  const globals = {window,document:doc,IS_REACT_ACT_ENVIRONMENT:true}
  const saved = Object.keys(globals).map(k => [k,Object.getOwnPropertyDescriptor(globalThis,k)] as const)
  for (const [key,value] of Object.entries(globals)) Object.defineProperty(globalThis,key,{configurable:true,value})
  const {hydrateRoot} = await import("react-dom/client")
  let root: ReturnType<typeof hydrateRoot>
  t.after(async () => {
    if (root) await act(async () => root.unmount())
    window.close()
    for (const [k,v] of saved) if(v)Object.defineProperty(globalThis,k,v);else Reflect.deleteProperty(globalThis,k)
  })
  await act(async () => {root=hydrateRoot(doc.querySelector("main")!,element)})
  const click = async (selector:string) => {
    const link = doc.querySelector<HTMLAnchorElement>(selector)
    assert.ok(link)
    await act(async () => link.click())
  }
  assert.equal(values().amount,"349")
  await click('.bp-options a[href*="plan=studio"]')
  assert.equal(values().amount,"699")
  await click('.bp-quantity a[aria-label="4 ბრენდი"]')
  assert.equal(values().amount,"899")
  assert.equal(line(".bp-total strong"),"8,99 ₾")
  await click('.bp-period a[href*="period=year"]')
  assert.equal(values().amount,"8990")
  assert.equal(values().period,"year")
  assert.equal(line(".bp-total strong"),"89,90 ₾")
  assert.match(line(".bp-summary")!, /800 კრედიტი/)
  await click('.bp-quantity a[aria-label="9 ბრენდი"]')
  assert.equal(values().extra,"6")
  assert.equal(values().amount,"18990")
  await click('.bp-options a[href*="plan=agency"]')
  assert.equal(values().extra,"0")
  assert.equal(values().amount,"20990")
})

test("pending payments resume only their existing order; active seats use server-provided differences", () => {
  const pending = render({pending:{id:"ref",amount:899,name:"Manager",seats:4}})
  try {
    assert.equal(pending.doc.querySelectorAll(".bp-options").length,0)
    assert.deepEqual(pending.values(),{kind:"resume",actor:"actor",id:"ref"})
    assert.equal(pending.doc.querySelector("a")?.getAttribute("href"),"/payment/bog/ref")
  } finally { pending.window.close() }
  const upgrade = render({
    active:{name:"Manager",seats:3,credits:600,end:"31.12.2026"},
    choices:[{...choices.find(c=>c.seats===4)!,amount:80,full:8000,current:"paid"}],
  })
  try {
    assert.equal(upgrade.values().amount,"80")
    assert.equal(upgrade.values().current,"paid")
    assert.equal(upgrade.line(".bp-total strong"),"0,80 ₾")
    assert.match(upgrade.line(".bp-summary")!,/სხვაობას/)
  } finally { upgrade.window.close() }
  const blocked = render({choices: choices.map(c=>({...c, disabled:true}))})
  try { assert.equal(blocked.doc.querySelector("form"),null) } finally { blocked.window.close() }
})


test("standard prices have no discount and an unavailable plan cannot be submitted", () => {
  const full = render({choices:planOptions(1, 4, null, Date.now()), discount:false,plan:"solo",extra:0})
  try {
    assert.equal(full.line(".bp-discount"),undefined)
    assert.equal(full.line(".bp-total strong"),"899 ₾")
    assert.equal(full.values().amount,"89900")
    assert.equal(full.values().plan,"studio")
    assert.equal(full.values().extra,"1")
    assert.equal(full.doc.querySelector('.bp-options a[href*="plan=solo"]'),null)
  } finally { full.window.close() }
})
