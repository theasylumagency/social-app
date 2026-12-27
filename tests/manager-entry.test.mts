import assert from "node:assert/strict"
import test from "node:test"
import { checkoutFields, checkoutIntent, entryPaths, verificationReturn } from "../src/lib/auth/entry"

const plans="/cabinet?tab=subscription"
const paidPaths=["/sandbox/start","/sandbox","/cabinet"]
const form=(query:string)=>{
  const data=new FormData()
  new URLSearchParams(query).forEach((v,k)=>data.append(k,v))
  return data
}

test("Manager public choice, signup, verification and login keep all six quantities and both billing periods",()=>{
  for(const [index,month] of [899,1099,1299,1499,1699,1899].entries()){
    for(const period of ["month","year"]){
      const extra=index+1
      const query="plan=studio&period="+period+"&extra="+extra
      const expected="/sandbox?"+query
      for(const path of paidPaths){
        const incoming=path+"?"+query+"&amount=1&renew=yes&current=other#ignored"
        assert.deepEqual(entryPaths(incoming,true),{next:expected,newUserNext:expected})
      }
      const verification=new URL(verificationReturn(expected),"https://app.unda.pro")
      assert.deepEqual(entryPaths(verification.searchParams.get("next"),true),{next:expected,newUserNext:expected})
      const quote=checkoutFields(new URLSearchParams(query))
      assert.ok(quote)
      assert.deepEqual(quote,checkoutFields(form(query)))
      assert.equal(quote.query,query)
      assert.equal(quote.brands,3+extra)
      assert.equal(quote.extra,extra)
      assert.equal(quote.standardPrice,month*(period==="year"?10:1))
    }
  }
})

test("malformed counts, duplicate fields and extras on non-Manager packages never turn into payable choices",()=>{
  const base="plan=studio&period=month&extra="
  for(const query of [
    ...["","0","01","7","10","-1","1.0","1e0","%201","1%20","%2B1","1%0A","1&extra=1","1&extra=6"].map(bad=>base+bad),
    "plan=solo&period=month&extra=1","plan=agency&period=year&extra=1","plan=__proto__&period=year&extra=1",
    base+"3&plan=studio",base+"2&period=year","period=month&extra=1","plan=studio&extra=1",
  ]){
    for(const path of paidPaths)assert.deepEqual(entryPaths(path+"?"+query,true),{next:plans,newUserNext:plans},query)
    assert.equal(checkoutFields(new URLSearchParams(query)),null,query)
    assert.equal(checkoutFields(form(query)),null,query)
  }
  assert.equal(checkoutIntent("studio","month",["1","2"]),null)
  assert.equal(checkoutIntent(["studio"],"month","1"),null)
  const files=form("plan=studio&period=month")
  files.set("extra",new Blob(["3"]))
  assert.equal(checkoutFields(files),null)
})

test("zero slots use the original checkout paths and callback receipts remain unchanged",()=>{
  for(const plan of ["solo","studio","agency"])for(const period of ["month","year"]){
    const query="plan="+plan+"&period="+period
    const choice=checkoutFields(form(query))
    assert.ok(choice)
    assert.equal(choice.extra,0)
    assert.equal(choice.query,query)
    assert.equal(entryPaths("/sandbox/start?"+query,true).next,"/sandbox?"+query)
  }
  for(const path of ["/sandbox?result=1","/cabinet?tab=subscription&plan=studio&period=month&extra=2#manager-seats"]){
    assert.deepEqual(entryPaths(path,true),{next:path,newUserNext:path})
  }
})
