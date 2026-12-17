import assert from "node:assert/strict"
import test from "node:test"
import {createElement} from "react"
import {renderToStaticMarkup} from "react-dom/server"
import {JSDOM} from "jsdom"
import {GAPicker} from "../src/app/cabinet/ga-picker"
import type {Access} from "../src/lib/brand/ga-link"

type Choice=NonNullable<Access["pending"]>["choices"][number]
const host="example.org"
const brand={id:"brand-1",name:"ჩვენი ბრენდი"}
const legacy={property:"101",stream:"11",host,name:"Site"}
const other={property:"202",stream:"22",host,name:"Archive",measurementId:"G-1234567890",tagMatch:"different"} as const
const correct={property:"303",stream:"33",host,name:"Site",measurementId:"G-ABCDEFGHIJ",tagMatch:"exact"} as const
const ambiguous={...correct,tagMatch:"multiple"} as const

function render(choices:Choice[],more=false,linked=false){
  const html=renderToStaticMarkup(createElement(GAPicker,{brand,host,linked,pending:{choices,version:"v1",more}}))
  const doc=JSDOM.fragment(html)
  const form=doc.querySelector("form")!
  const list=Array.from(form.querySelectorAll<HTMLButtonElement>('button[name="choice"]'))
  return {doc,form,list,values:list.map(b=>b.value)}
}

test("a single matching tag comes first, with original index, explicit confirmation and reversible manual choice",()=>{
  const {form,list,values}=render([legacy,other,correct])
  assert.deepEqual(values,["2","0","1","cancel"])
  assert.equal(form.getAttribute("action"),"/cabinet/brand")
  assert.equal(form.getAttribute("method"),"post")
  assert.deepEqual(Array.from(form.querySelectorAll("input"),i=>[i.type,i.name,i.value]),
    [["hidden","id",brand.id],["hidden","action","ga.choose"],["hidden","version","v1"]])
  assert(list.every(b=>b.type==="submit"&&b.form===form))
  assert.match(form.querySelector("h3")!.textContent,/გირჩევთ/)
  assert.match(form.textContent,/მთავარ გვერდზე/)
  assert.ok(form.textContent.includes(brand.name))
  assert.equal(list[0]!.closest("details"),null)
  assert.equal(form.querySelector("details")?.open,false)
  assert.equal(form.querySelectorAll("details button").length,2)
  for(const text of [host,correct.name,correct.measurementId,correct.property,correct.stream,"დაკავშირება"])
    assert.ok(list[0]!.textContent.includes(text))
  assert.equal(form.querySelector("[autofocus], [checked], [aria-pressed], script"),null)
})

test("more results keep a visible match without claiming it is the only choice and replacement is explicit",()=>{
  const {form,list,values}=render([other,correct],true,true)
  assert.deepEqual(values,["1","0","more","cancel"])
  assert.doesNotMatch(form.textContent,/გირჩევთ/)
  assert.match(list[0]!.textContent,/კოდი ნაპოვნია/)
  assert.match(list[0]!.textContent,/შეცვლა/)
  assert.match(form.textContent,/არსებულ კავშირს/)
  assert.match(form.textContent,/ძებნის გაგრძელება/)
  assert.equal(list.at(-2)!.closest("details"),null)
})

test("ambiguous matches have the same priority, while nonmatching streams remain accessible",()=>{
  const second={...other,tagMatch:"multiple"} as const
  const {form,values}=render([legacy,second,ambiguous])
  assert.deepEqual(values,["1","2","0","cancel"])
  assert.equal(form.querySelectorAll('button[data-match="true"]').length,2)
  assert.doesNotMatch(form.textContent,/გირჩევთ/)
  assert.match(form.textContent,/რამდენიმე ნაკადი/)
  const only=render([ambiguous]).form
  assert.match(only.textContent,/რამდენიმე ტეგი/)
  assert.equal(only.querySelector("details"),null)
  assert.doesNotMatch(only.textContent,/გირჩევთ/)
})

test("mismatched, unavailable and pre-upgrade choices offer manual selection with no endorsement",()=>{
  const missing=render([other])
  assert.match(missing.form.textContent,/კოდი ამ სიაში არ ჩანს/)
  const unavailable=render([legacy,{...other,tagMatch:"unknown"}])
  assert.match(unavailable.form.textContent,/ავტომატურად ვერ გადავამოწმეთ/)
  assert.deepEqual(unavailable.values,["0","1","cancel"])
  for(const {form} of [missing,unavailable]){
    assert.doesNotMatch(form.textContent,/გირჩევთ|undefined|კოდი ემთხვევა/)
    assert.equal(form.querySelector('details, button[data-match="true"]'),null)
  }
})

test("an empty search offers only continuation or cancellation, and never offers a spurious connection",()=>{
  const first=render([],true)
  assert.match(first.form.textContent,/ძებნა ჯერ არ დასრულებულა/)
  assert.deepEqual(first.values,["more","cancel"])
  const last=render([])
  assert.match(last.form.textContent,/წვდომა/)
  assert.deepEqual(last.values,["cancel"])
  assert.equal(last.form.querySelector(".web-match"),null)
})

test("stream names are text and cannot introduce another control",()=>{
  const name='<button name="choice" value="99">Site</button>'
  const {form,list,values}=render([{...legacy,name}])
  assert.deepEqual(values,["0","cancel"])
  assert.equal(form.querySelectorAll("button").length,2)
  assert.equal(list[0]!.querySelector("bdi")!.textContent,name)
})
