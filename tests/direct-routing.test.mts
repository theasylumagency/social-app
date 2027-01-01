import test from "node:test"
import assert from "node:assert/strict"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { ConnectionChoices } from "../src/app/workspace/connections-client"
import { SocialConnectionService } from "../src/application/social-connections/service"
import { ConnectionFlowError } from "../src/application/social-connections/connection-flow"
import type { SocialConnectionFlowStore, SocialConnectionProvider, ConnectionContextCipher } from "../src/application/social-connections/connection-flow"
import { SocialProviderRegistry } from "../src/application/social-connections/provider-registry"

function cards(name:string, handle:string, available:boolean) {
  return renderToStaticMarkup(createElement(ConnectionChoices,{
    directFacebook:{name,href:"/api/meta/trial?brand=rodo",csrf:"private-proof"},
    directInstagram:{username:handle,connected:!!handle,href:"/api/meta/trial?panel=channels&brand=rodo#instagram"},
    accounts:[],available,disabled:false,busy:false,onLinkedIn:()=>{},onFacebook:()=>{},facebookBusy:false
  }))
}
test("new brand has only a direct Page entry and a separate LinkedIn action, IG waits for Page",()=>{
  const markup=cards("","",true)
  assert.doesNotMatch(markup,/href="\/api\/meta\/trial|private-proof/)
  assert.match(markup,/Facebook-ის დაკავშირება ↗/)
  assert.match(markup,/მონიშნული დატოვე/)
  assert.match(markup,/რა ნებართვებს ითხოვს UNDA/)
  assert.doesNotMatch(markup,/panel=channels|unda_pro|Zernio/)
  assert.match(markup,/ჯერ დააკავშირე Facebook გვერდი/)
  assert.match(markup,/LinkedIn-ის დაკავშირება/)
  assert.equal(markup.match(/<button/g)?.length,2)
  assert.match(cards("","",false),/Facebook-ის დაკავშირება ↗/)
})
test("Meta controls do not require the LinkedIn provider and show only the connected identity",()=>{
  const pending=cards("RODO","",false)
  assert.match(pending,/panel=channels&amp;brand=rodo#instagram/)
  assert.doesNotMatch(pending,/<button|unda_pro/)
  assert.match(pending,/Instagram-ის დაკავშირება/)
  const connected=cards("RODO","rodo_test",true)
  assert.match(connected,/@rodo_test/)
  assert.match(connected,/Facebook-ის კავშირის მართვა/)
  assert.match(connected,/Instagram-ის კავშირის მართვა/)
})
test("unconfigured Meta channels cannot fall back to a hosted login",()=>{
  const html=renderToStaticMarkup(createElement(ConnectionChoices,{accounts:[],available:true,disabled:false,busy:false,onLinkedIn:()=>{},onFacebook:()=>{},facebookBusy:false}))
  assert.doesNotMatch(html,/href=|Facebook-ზე გადასვლა|Instagram-ზე გადასვლა/)
  assert.equal(html.match(/<button/g)?.length,1)
})
test("linkedIn-only broker refuses both Meta channels before provisioning and at old flow completion",async()=>{
  let calls=0
  let channel="facebook"
  const store={async transaction(_owner:string,_key:unknown,run:(ctx:unknown)=>Promise<unknown>){
    calls++
    return run({intent:{channel,step:"select_page",expiresAt:new Date(Date.now()+60000)}})
  }} as unknown as SocialConnectionFlowStore
  const registry=new SocialProviderRegistry<SocialConnectionProvider>([])
  const service=new SocialConnectionService(store,registry,{} as ConnectionContextCipher,"https://app.unda.pro","session",c=>c==="linkedin")
  const id="52e42326-abc2-45e5-b3df-fc4bc0003432"
  const denied=(e:unknown)=>e instanceof ConnectionFlowError&&e.code==="invalidFlow"
  for(const meta of ["facebook","instagram"] as const){
    const before=calls
    channel=meta
    await assert.rejects(service.begin("owner","brand",meta),denied)
    assert.equal(before,calls)
    await assert.rejects(service.pages("owner",id),denied)
    await assert.rejects(service.selectPage("owner",id,"page"),denied)
  }
  await assert.rejects(service.begin("owner","brand","linkedin"),/Social provider is not configured/)
})
