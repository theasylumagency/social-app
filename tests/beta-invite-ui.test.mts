import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime"
import { JSDOM } from "jsdom"
import { AuthForm } from "../src/app/(auth)/auth-form"

test("only an active invitation on a closed beta Google login adds a second entry", () => {
  const until = Math.floor(Date.now()/1000)+1800
  const form=(closedBeta:boolean, google:boolean, inviteUntil:number|null, mode:"login"|"forgot"="login")=>{
    const auth = createElement(AuthForm, { mode, closedBeta, google, inviteUntil })
    const tree = createElement(AppRouterContext.Provider, { value: {} as AppRouterInstance }, auth)
    return JSDOM.fragment(renderToStaticMarkup(tree))
  }
  for(const other of [form(true,true,null),form(false,true,until),form(true,false,until),form(true,true,until,"forgot")]){
    assert.doesNotMatch(other.textContent!,/Google-ით რეგისტრაცია/)
  }
  const view=form(true,true,until)
  assert.match(view.textContent!,/მხოლოდ მოწვევით/)
  assert.match(view.textContent!,/თბილისის დროით \d{2}:\d{2}-მდე/)
  assert.match(view.textContent!,/Google-ით რეგისტრაცია/)
  assert.match(view.textContent!,/Google-ით შესვლა/)
  assert.ok(view.querySelector("input[autocomplete=current-password]"))
  assert.equal(view.querySelector('a[href*="/register"]'),null)
})
