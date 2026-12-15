import assert from "node:assert/strict"
import test from "node:test"
import { renderToStaticMarkup } from "react-dom/server"
import { JSDOM } from "jsdom"
import type { Pool } from "pg"
import { SiteRequests } from "../src/app/cabinet/site-requests"
import type { Membership } from "../src/lib/billing/orders"
import type { Profile } from "../src/lib/billing/workspace"
import type { Requests } from "../src/lib/brand/site-requests"

async function panel(state:Profile["site_state"],plan:string,period:string,entries:Requests["entries"]=[],reserved=false){
  const brand:Profile={id:"a",name:"Brand",website:state==="existing"?"https://example.com":"",notes:"",archived:false,site_state:state}
  const m={workspace_id:"w",cycle_start:new Date(0),cycle_end:new Date(42),access_plan:plan,access_period:period,refund_requested_at:null} as Membership
  const pool={query:async(sql:string)=>sql.includes("DISTINCT ON")?{rows:entries}:{rowCount:Number(reserved)}} as unknown as Pool
  const doc=new JSDOM(renderToStaticMarkup(await SiteRequests({pool,owner:"o",brand,m}))).window.document
  const kinds=Array.from(doc.querySelectorAll<HTMLInputElement>("input[name=kind]"),f=>f.value)
  return {doc,kinds}
}

test("site offers reflect the effective period, site state and plan",async()=>{
  const yearly=await panel("none","solo","year")
  assert.deepEqual(yearly.kinds,["site","estimate"])
  assert.match(yearly.doc.body.textContent,/დომენი შენს სახელზე/)
  assert.match(yearly.doc.body.textContent,/სატესტო გადახდით/)
  assert.equal(yearly.doc.querySelector("form")!.getAttribute("action"),"/cabinet/brand")
  const monthly=await panel("none","solo","month")
  assert.deepEqual(monthly.kinds,["estimate"])
  assert.match(monthly.doc.querySelector("a")!.href,/period=year/)
  assert.deepEqual((await panel("unknown","solo","year")).kinds,[])
  assert.deepEqual((await panel("building","solo","year")).kinds,["estimate"])
  assert.deepEqual((await panel("existing","solo","year")).kinds,["analytics","campaign","estimate"])
  for(const plan of ["studio","agency"]){
    assert.deepEqual((await panel("none",plan,"year")).kinds,["estimate"])
    assert.deepEqual((await panel("existing",plan,"year")).kinds,["analytics","estimate"])
  }
})

test("a pending request has a scoped withdrawal button, an assigned one cannot be withdrawn",async()=>{
  const entry={kind:"site",id:"a".repeat(64),note:"<b>test</b>",status:"pending",created_at:new Date(0)} as const
  const pending=await panel("none","solo","year",[entry],true)
  assert.deepEqual(pending.kinds,["estimate"])
  assert.equal(pending.doc.querySelector(".sr-note")!.textContent,entry.note)
  assert.ok(pending.doc.querySelector('input[value="site.cancel"]'))
  const working=await panel("none","solo","year",[{...entry,status:"working"}],true)
  assert.equal(working.doc.querySelector('input[value="site.cancel"]'),null)
  const other=await panel("existing","solo","year",[],true)
  assert.deepEqual(other.kinds,["analytics","estimate"])
  assert.match(other.doc.body.textContent,/სხვა ბრენდისთვის/)
})
