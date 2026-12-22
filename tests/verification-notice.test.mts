import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { JSDOM } from "jsdom"
import { entryPaths, verificationReturn } from "../src/lib/auth/entry"
import { addVerificationNotice, verificationCookie, verificationState } from "../src/app/_server/verification"
import { VerificationStatus } from "../src/app/(auth)/login/verification-status"

const origin = "https://app.example.test"
const route = "/api/auth/verify-email?token=sample-only"
function outcome(location: string, path = route) {
  const response = new Response(null, { status:302, headers:{ location } })
  addVerificationNotice(new Request(origin + path),response,origin)
  const url = new URL(response.headers.get("location")!,origin)
  const cookie = response.headers.get("set-cookie") ?? ""
  const id = cookie.split(";")[0]?.split("=")[1]
  const params = Object.fromEntries(url.searchParams)
  return { params, url, cookie, state:verificationState(params, id) }
}

test("verified account has a single sign-in action, preserving intent after sign-up, resend and auto-resend",()=>{
  for (const next of ["/research?website=example.org&via=friend","/sandbox?plan=studio&period=year","/cabinet?tab=subscription","/"]) {
    for (const target of [verificationReturn(next),next]) {
      const result=outcome(target)
      assert.equal(result.state,"success")
      assert.equal(result.url.pathname,"/login")
      assert.equal(result.params.next,next)
      assert.equal(result.cookie.startsWith(verificationCookie+"="),true)
      assert.match(result.cookie,/Path=\/login; Max-Age=300; HttpOnly; SameSite=Lax; Secure/)
      assert.doesNotMatch(result.url.href + result.cookie,/sample-only/)
      const page=JSDOM.fragment(renderToStaticMarkup(createElement(VerificationStatus,{confirmed:true,next})))
      assert.match(page.textContent!,/ანგარიში წარმატებით დადასტურდა/)
      assert.equal(page.querySelectorAll("a,button,form,input").length,1)
      const link=page.querySelector("a")!
      assert.equal(link.textContent,"შესვლა")
      const login=new URL(link.getAttribute("href")!,origin)
      assert.equal(login.pathname,"/login")
      assert.deepEqual([...login.searchParams.keys()],["next"])
      assert.equal(entryPaths(login.searchParams.get("next"),true).next,next)
    }
  }
})

test("failed verification cannot show success, including after a previous successful link",()=>{
  const signup=verificationReturn("/research")
  for (const location of [signup+"&error=INVALID_TOKEN",signup+"&error=TOKEN_EXPIRED","/?error=TOKEN_EXPIRED"]){
    const result=outcome(location)
    assert.equal(result.state,"error")
    assert.equal(result.cookie,"")
  }
  const success=outcome(signup)
  assert.equal(verificationState({verified:"1"}),null)
  assert.equal(verificationState(success.params),null)
  assert.equal(verificationState(success.params,"different-notice"),null)
  assert.equal(verificationState({...success.params,error:"TOKEN_EXPIRED"},success.params.receipt),"error")
  assert.equal(verificationState({...success.params,verified:["1","1"]},success.params.receipt),null)
  const errorPage=JSDOM.fragment(renderToStaticMarkup(createElement(VerificationStatus,{confirmed:false,next:"/research"})))
  assert.match(errorPage.textContent!,/ბმული არასწორია ან ვადა გაუვიდა/)
  assert.doesNotMatch(errorPage.textContent!,/წარმატებით დადასტურდა/)
  assert.equal(outcome(verificationReturn("//other.example")).params.next,"/")
})

test("unrelated callbacks, password resets and email changes keep their original destinations",()=>{
  for (const [location,path] of [
    [verificationReturn("/research"),"/api/auth/callback/google"],
    ["/reset-password","/api/auth/reset-password"],
    ["/account?tab=security",route],
    ["https://other.example/login?verified=1",route],
  ] as const) {
    const result=outcome(location,path)
    assert.equal(result.cookie,"")
    assert.equal(result.url.href,new URL(location,origin).href)
    assert.equal(result.state,null)
  }
})
