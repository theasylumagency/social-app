import assert from "node:assert/strict"
import test from "node:test"
import { adConfigId, adGrant, adManagementConfigId, isAdsCallback, managementPilot } from "../src/infrastructure/meta/ad-config"
import { callbackPath, metaOrigin, type Pilot } from "../src/infrastructure/meta/pilot"
import type { AdConnection } from "../src/infrastructure/postgres/ad-attempts"
import { adFlow, adReturn } from "../src/infrastructure/web/ad-flow"
import { adCookie, adPanel, adResultCookie, readAdResult, selectedAd } from "../src/infrastructure/web/ad-view"

const session = "test-session"
const business = "4568349533377368"
const other = "2956711234714981"
const state = "ad_" + "z".repeat(40)
const pilot: Pilot = {
  ownerId: "owner", brandId: "brand", pageId: "33", connectedPage: { id: "33", name: "Page" },
  key: Buffer.alloc(32, 1).toString("base64"),
  graph: { appId: "1717116366864383", configId: "1133523323058693", businessId: business,
    version: "v27.0", redirectUri: metaOrigin + callbackPath, appSecret: "test-secret" },
}
const grant = adGrant(pilot, session)!
const form = new URLSearchParams({ action: "ads_read", csrf: grant.csrf }).toString()
const post = (body = form, origin = metaOrigin, href = grant.href, type = "application/x-www-form-urlencoded") =>
  new Request(metaOrigin + href, { method: "POST", body, headers: { origin, "content-type": type } })
const callback = (params = "code=test-code", method = "GET") =>
  new Request(metaOrigin + callbackPath + "?state=" + state + "&" + params, { method })
const first = { id: "act_9007199254740993", name: "ანგარიში", currency: "GEL",
  timezone_name: "Asia/Tbilisi", account_status: 1, business: { id: business } }
const unrelated = { ...first, id: "act_123456", name: "foreign-account", business: { id: other } }
const unknown = { ...first, id: "act_345678", name: "unknown-account", business: null }

function fixture(...results: unknown[]) {
  let pending = false
  const expected = { ownerId: pilot.ownerId, brandId: pilot.brandId, sessionId: session, review: false }
  const calls: string[] = []
  let linked: AdConnection | null = null
  let current = "", serial = 0
  const checkScope = (...args: unknown[]) => assert.deepEqual(args.slice(0,3), [expected, pilot.pageId, business])
  const attempts: Parameters<typeof adFlow>[3] = {
    async startManagement(){ throw Error("unrequested management start") },
    async consumeManagement(){ throw Error("unrequested management consume") },
    async finishManagement(){ throw Error("unrequested management finish") },
    async connection(...args) { checkScope(...args); return linked },
    async offer(...args) {
      checkScope(...args)
      assert.equal(args[3], state)
      current = String(++serial).padStart(43, "z")
      return current
    },
    async bind(...args) {
      checkScope(...args)
      const [,,, nonce, account] = args
      if (!nonce || current !== nonce || linked || account.businessId !== business || account.status !== 1) return false
      current = ""
      linked = { ...account, businessId: business, status: 1, revision: "revision-" + serial, connectedAt: new Date().toISOString() }
      return true
    },
    async recheck(...args) {
      checkScope(...args)
      const [,,,nonce,revision,account] = args
      if (!linked || !nonce || current !== nonce || revision !== linked.revision || account.id !== linked.id) return false
      current = ""
      linked = { ...linked, name: account.name }
      return true
    },
    async disconnect(...args) {
      checkScope(...args)
      if (!linked || args[3] !== linked.revision) return false
      current = ""
      linked = null
      return true
    },
    async start(...args) {
      assert.deepEqual(args, [expected, pilot.pageId, business])
      calls.push("start")
      current = ""
      pending = true
      return state
    },
    async consume(...args) {
      assert.deepEqual(args, [expected, state, pilot.pageId, business])
      calls.push("consume")
      if (!pending) return false
      pending = false
      return true
    },
  }
  const transport: typeof fetch = async (url, options) => {
    calls.push(options?.method + " " + new URL(String(url)).pathname)
    const result = results.shift()
    if (result instanceof Error) throw result
    return result instanceof Response ? result : Response.json(result ?? {})
  }
  const run = (request: Request) => adFlow(request, pilot, session, attempts, transport)
  const finish = async (params?: string) => {
    assert.equal((await run(post())).status, 200)
    const res = await run(callback(params))
    assert.equal(res.status, 303)
    assert.equal(res.headers.get("location"), adReturn)
    assert.equal(res.headers.get("cache-control"), "private, no-store")
    assert.equal(res.headers.get("referrer-policy"), "no-referrer")
    const cookie = res.headers.get("set-cookie")!
    assert.ok(cookie.startsWith(adCookie + "="))
    assert.match(cookie, /; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=180$/)
    assert.doesNotMatch(cookie, /test-token|test-code|test-secret|foreign-account|unknown-account/)
    return readAdResult(pilot, session, receipt(cookie))
  }
  const panel = async (value?: string) => (await adPanel(attempts, pilot, session, value))!
  const inspect = async (params?: string) => {
    assert.equal((await run(post())).status, 200)
    const response = await run(callback(params))
    assert.equal(response.status, 303)
    const value = receipt(response.headers.get("set-cookie")!)
    return { value, view: await panel(value) }
  }
  const submit = async (proof: string, value = "", action = "ads_link") => {
    const request = post(new URLSearchParams({action, proof, csrf: grant.csrf}).toString())
    if (value) request.headers.set("cookie", adCookie + "=" + value)
    const res = await run(request)
    assert.equal(res.status, 303)
    assert.equal(res.headers.get("location"), adReturn)
    return panel(receipt(res.headers.get("set-cookie")!))
  }
  return { run, calls, finish, inspect, panel, submit, saved: () => linked }
}
const receipt = (cookie: string) => cookie.split(";")[0]!.slice(adCookie.length + 1)
const token = { access_token: "test-token" }
const owned = "GET /v27.0/" + business + "/owned_ad_accounts"
const grants = { data: [{ permission: "ads_read", status: "granted" }] }
const unsupported = () => Response.json({ error: { code: 100, error_subcode: 33 } }, { status: 400 })

test("only connected Pages in either of the two pilot portfolios get an ad grant", () => {
  for (const businessId of [business, other]) {
    const g = adGrant({ ...pilot, graph: { ...pilot.graph, businessId } }, session)
    assert.ok(g)
    assert.equal(new URL(g.settings).searchParams.get("business_id"), businessId)
    assert.equal(g.billing,"https://business.facebook.com/latest/billing_hub?business_id="+businessId)
    assert.equal(g.settings,"https://business.facebook.com/latest/settings/ad_accounts/?business_id="+businessId)
    if (businessId === other) assert.notEqual(g.csrf, grant.csrf)
  }
  assert.equal(adGrant(pilot, ""), null)
  const unlinked = { ...pilot }
  delete unlinked.connectedPage
  const unassigned = { ...pilot.graph }
  delete unassigned.businessId
  assert.equal(adGrant(unlinked, session), null)
  for (const change of [{ pageId: "42" }, { pageId: "" },
    { graph: { ...pilot.graph, appId: "123" } }, { graph: unassigned },
    { graph: { ...pilot.graph, businessId: "123" } }]) {
    assert.equal(adGrant({ ...pilot, ...change }, session), null)
  }
})

test("start accepts only the correct session proof, origin, action, brand and bounded form", async () => {
  const { run, calls } = fixture()
  for (const request of [
    new Request(metaOrigin + grant.href), post(form, "https://foreign.invalid"),
    post(form, metaOrigin, grant.href + "&panel=ads"), post(form, metaOrigin, grant.href + "2"),
    post(form, metaOrigin, grant.href, "text/plain"), post("action=ads_read"), post(form + "&action=ads_read"),
    post(form.replace("ads_read", "ads_management")), post(form + "&brand=foreign"),
    post(form.replace(grant.csrf, adGrant(pilot, "other-session")!.csrf)), post(form + "&".repeat(257)),
  ]) assert.equal((await run(request)).status, 403)
  assert.deepEqual(calls, [])
  const response = await run(post())
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("cache-control"), "private, no-store")
  const { url } = await response.json()
  const login = new URL(url)
  assert.equal(login.origin + login.pathname, "https://www.facebook.com/v27.0/dialog/oauth")
  assert.deepEqual(Object.fromEntries(login.searchParams), {
    client_id: pilot.graph.appId, config_id: adConfigId, state, redirect_uri: pilot.graph.redirectUri, response_type: "code",
  })
  assert.notEqual(adConfigId, pilot.graph.configId)
  assert.deepEqual(calls, ["start"])
})

test("callback rejects overridden routing, malformed states and replay before exchange", async () => {
  const { run, calls } = fixture()
  for (const request of [callback("code=x&state=" + state), callback("code=x&panel=ads"),
    callback("code=x&brand=elsewhere"), callback("code=x", "POST"),
    new Request(metaOrigin + callbackPath + "?state=short&code=x"),
    new Request(metaOrigin + callbackPath + "?state=" + "x".repeat(43) + "&code=x")]) {
    assert.equal((await run(request)).status, 403)
  }
  assert.deepEqual(calls, [])
  await run(post())
  assert.equal((await run(callback("error=access_denied"))).status, 303)
  const replay = await run(callback())
  assert.equal(replay.status, 403)
  assert.equal(replay.headers.has("set-cookie"), false)
  assert.deepEqual(calls, ["start", "consume", "consume"])
})

test("cancellation and invalid responses consume state without contacting Graph", async () => {
  for (const [params, kind] of [["error=access_denied&code=ignore", "cancelled"], ["error_reason=user_denied", "cancelled"],
    ["error=server_error", "failed"], ["error_description=test-secret&code=x", "failed"],
    ["code=", "failed"], ["code=x&code=y", "failed"], ["", "failed"]] as const) {
    const { finish, calls } = fixture()
    assert.deepEqual(await finish(params), { kind })
    assert.deepEqual(calls, ["start", "consume"])
  }
})

test("a complete owned inventory needs no profile lookup and never trusts a conflicting owner", async () => {
  const { finish, calls } = fixture(token, { data: [{ ...first, business: undefined }] })
  assert.deepEqual(await finish(), {kind:"matched",count:1,sample:[
    {name:first.name,last:"0993",active:true,currency:"GEL",timezone:"Asia/Tbilisi"},
  ]})
  assert.deepEqual(calls, ["start","consume","POST /v27.0/oauth/access_token",owned])
  assert.deepEqual(await fixture(token,{data:[first,unrelated]}).finish(),{kind:"failed"})
})

test("an empty portfolio requires a complete read and a confirmed ads grant",async()=>{
  const {finish,calls}=fixture(token,{data:[]},grants)
  assert.deepEqual(await finish(),{kind:"portfolioEmpty"})
  assert.deepEqual(calls,["start","consume","POST /v27.0/oauth/access_token",owned,"GET /v27.0/me/permissions"])
  for(const permissions of [{data:[]},{data:[{permission:"ads_read",status:"declined"}]},
    {data:[{permission:"business_management",status:"granted"}]}]){
    assert.deepEqual(await fixture(token,{data:[]},permissions).finish(),{kind:"portfolioAccess"})
  }
  for(const response of [{},{...grants,paging:{next:"https://foreign.invalid"}},new Error("test-token")]){
    assert.deepEqual(await fixture(token,{data:[]},response).finish(),{kind:"failed"})
  }
})

test("a permission error or partial read is never treated as an empty portfolio, no profile retry",async()=>{
  for(const code of [10,200]){
    const {finish,calls}=fixture(token,Response.json({error:{code}},{status:400}))
    assert.deepEqual(await finish(),{kind:"portfolioAccess"})
    assert.equal(calls.length,4)
  }
  const {finish,calls}=fixture(token,{data:[],paging:{next:"https://foreign.invalid",cursors:{after:"cursor"}}},unsupported())
  assert.deepEqual(await finish(),{kind:"failed"})
  assert.deepEqual(calls.slice(-2),[owned,owned])
})

test("if the portfolio edge is unavailable only verified profile matches are shown as partial", async () => {
  const long = "🍀".repeat(80)
  const { finish, calls } = fixture(token, unsupported(), { data: [unrelated, unknown, first,
    { ...first, id: "act_100002", name: long, account_status: 2 },
    { ...first, id: "act_100003" }, { ...first, id: "act_100004", name:long }] })
  const sample = { name: first.name, last: "0993", active: true, currency: "GEL", timezone: "Asia/Tbilisi" }
  assert.deepEqual(await finish(), { kind: "matched", partial:true, count: 4, sample: [
    sample, { ...sample, last: "0003" }, { ...sample, name: "🍀".repeat(60), last: "0004" },
  ] })
  assert.deepEqual(calls, ["start", "consume", "POST /v27.0/oauth/access_token", owned, "GET /v27.0/me/adaccounts"])
})

test("empty, unrelated and unverified inventories disclose no other account details", async () => {
  for (const data of [[], [unrelated], [unknown], [unrelated, unknown]]) {
    assert.deepEqual(await fixture(token, unsupported(), { data }).finish(), {kind:"portfolioUnavailable"})
  }
})

test("permissions, exchange, transport and malformed responses are never reported as empty", async () => {
  const denied = () => Response.json({ error: { code: 10, message: "ads_read test-secret" } }, { status: 403 })
  for (const [results, kind] of [[[denied()], "permissions"], [[token, denied()], "portfolioAccess"],
    [[{}], "failed"], [[new Error("test-secret")], "failed"], [[token, { data: [null] }], "failed"],
    [[token, new Response(null, { status: 503 })], "failed"]] as const) {
    assert.deepEqual(await fixture(...results).finish(), { kind })
  }
})

test("the receipt is authenticated, expires after 180 seconds and cannot move across connections", t => {
  const now = Date.now()
  const value = receipt(adResultCookie(pilot, session, { kind: "empty" }))
  assert.deepEqual(readAdResult(pilot, session, value), { kind: "empty" })
  for (const invalid of [undefined, "", "!".repeat(50), "x".repeat(3501), (value[0] === "x" ? "y" : "x") + value.slice(1)])
    assert.equal(readAdResult(pilot, session, invalid), null)
  assert.equal(readAdResult(pilot, "other", value), null)
  for (const change of [{ ownerId: "other" }, { brandId: "other" }, { pageId: "123" },
    { graph: { ...pilot.graph, businessId: other } }, { key: Buffer.alloc(32, 2).toString("base64") }])
    assert.equal(readAdResult({ ...pilot, ...change }, session, value), null)
  t.mock.method(Date, "now", () => now + 181000)
  assert.equal(readAdResult(pilot, session, value), null)
})

test("the cabinet distinguishes missing access, another business, cancellation and an empty result",async()=>{
  const {createElement}=await import("react")
  const {renderToStaticMarkup}=await import("react-dom/server")
  const {AdAccountCheck}=await import("../src/app/workspace/connections-client")
  function render(kind:"empty"|"permissions"|"different"|"cancelled"|"unknown"|"portfolioEmpty"|"portfolioAccess"|"portfolioUnavailable"|null){
    return renderToStaticMarkup(createElement(AdAccountCheck,{panel:{...grant,check:kind?{kind}:null},
      page:"A & B",disabled:false,busy:false,start(){throw Error("unexpected automatic check")}}))
  }
  assert.match(render(null),/სარეკლამო ანგარიშების შემოწმება/)
  assert.match(render(null),/თანხა არ დაიხარჯება/)
  assert.doesNotMatch(render("empty"),/Create a new ad account|billing_hub/)
  assert.match(render("portfolioEmpty"),/Create a new ad account/)
  assert.match(render("empty"),/business\.facebook\.com\/latest\/settings\/ad_accounts/)
  assert.match(render("permissions"),/ვადა გაუვიდა/)
  assert.match(render("cancelled"),/ისევ დაკავშირებულია/)
  assert.match(render("different"),/სხვა ბიზნესს/)
  assert.match(render("unknown"),/მფლობელი არ გვაჩვენა/)
  assert.match(render("portfolioEmpty"),/ხელმისაწვდომი სარეკლამო ანგარიში ვერ ვიპოვეთ/)
  assert.match(render("portfolioAccess"),/ნახვის უფლება არ მოგვცა/)
  assert.match(render("portfolioUnavailable"),/სია ვერ მოგვაწოდა/)
  for(const kind of ["permissions","different","unknown","cancelled","portfolioAccess","portfolioUnavailable"] as const){
    assert.doesNotMatch(render(kind),/Create a new ad account|billing_hub|ads_management|access_token/)
  }
})

test("only an explicit, current, signed choice can save a matched active account, even after an inactive one",async()=>{
  const second={...first,id:"act_200002",name:"Second"}
  const {run,inspect,panel,submit,saved,calls}=fixture(token,unsupported(),{data:[unrelated,unknown,
    {...first,id:"act_100001",account_status:2},first,second]})
  const {value,view}=await inspect()
  assert.equal(view.linked,null)
  assert.equal(saved(),null)
  assert.equal(view.choices.length,3)
  assert.equal(view.choices[0]!.proof,"")
  const proof=view.choices[2]!.proof
  assert.equal(proof.length,43)
  assert.doesNotMatch(JSON.stringify(view),/9007199254740993|200002|test-token|test-secret|foreign-account|unknown-account/)
  assert.equal(selectedAd(pilot,"other",value,proof),null)
  assert.equal(selectedAd({...pilot,brandId:"other"},session,value,proof),null)
  assert.equal(selectedAd({...pilot,pageId:"41"},session,value,proof),null)
  const body=new URLSearchParams({action:"ads_link",csrf:grant.csrf,proof}).toString()
  for(const request of [post(body+"&id=200002"),post(body.replace(grant.csrf,"a".repeat(43))),
    post(body,"https://untrusted.invalid"),post(body+"&proof="+proof),post(body.replace(proof,"200002"))]){
    request.headers.set("cookie",adCookie+"="+value)
    assert.equal((await run(request)).status,403)
  }
  for(const result of [await submit(proof),await submit("x".repeat(43),value),
    await submit(proof,value+"; "+adCookie+"="+value),await submit(proof,"!"+value)]){
    assert.equal(result.notice,"stale")
    assert.equal(result.linked,null)
  }
  const count=calls.length
  const savedView=await submit(proof,value)
  assert.equal(savedView.notice,"saved")
  assert.equal(savedView.linked?.last,"0002")
  assert.deepEqual(savedView.choices,[])
  assert.equal(calls.length,count)
  assert.equal(saved()?.id,"200002")
  assert.doesNotMatch(JSON.stringify(saved()),/token|secret|code|authorization|nonce/i)
  assert.deepEqual((await panel()).linked,savedView.linked)
  assert.equal((await submit(proof,value)).notice,"stale")
  assert.equal((await submit(view.choices[1]!.proof,value)).notice,"stale")
  assert.equal((await submit(proof,"","ads_unlink")).notice,"stale")
  const unlink=savedView.linked!.unlink
  assert.equal((await submit(unlink,"","ads_unlink")).notice,"removed")
  assert.equal((await panel()).linked,null)
  assert.equal((await submit(proof,value)).notice,"stale")
  assert.equal((await submit(unlink,"","ads_unlink")).notice,"stale")
})

test("cancel, missing account, inactive account and permissions errors never replace a saved account",async()=>{
  const replacement={...first,id:"act_200002"}
  const {inspect,submit,saved,panel}=fixture(token,{data:[first]}, token,{data:[replacement]},
    token,{data:[{...first,account_status:2}]},token,{data:[replacement,{...first,name:"Renamed"}]},
    token,unsupported(),{data:[replacement]},token,Response.json({error:{code:10}},{status:400}))
  const {view,value}=await inspect()
  await submit(view.choices[0]!.proof,value)
  const initial=saved()
  assert.equal((await inspect("error=access_denied")).view.check?.kind,"cancelled")
  for(let i=0;i<2;i++){
    const changed=(await inspect()).view
    assert.equal(changed.notice,"changed")
    assert.deepEqual(changed.choices,[])
    assert.deepEqual(saved(),initial)
  }
  const verified=(await inspect()).view
  assert.equal(verified.notice,"verified")
  assert.equal(verified.linked?.name,"Renamed")
  assert.equal((await inspect()).view.check?.kind,"portfolioUnavailable")
  assert.equal((await inspect()).view.check?.kind,"portfolioAccess")
  assert.equal((await panel()).linked?.name,"Renamed")
  assert.equal(saved()?.id,initial?.id)
})

test("expired, superseded and inactive choices have no authority to create a connection",async t=>{
  const {inspect,submit,saved}=fixture(token,{data:[{...first,account_status:2}]},token,{data:[first]},token,{data:[first]})
  assert.deepEqual((await inspect()).view.choices,[])
  const old=await inspect(),fresh=await inspect()
  assert.equal((await submit(old.view.choices[0]!.proof,old.value)).notice,"stale")
  assert.equal((await submit(old.view.choices[0]!.proof,fresh.value)).notice,"stale")
  const now=Date.now()
  t.mock.method(Date,"now",()=>now+181000)
  assert.equal((await submit(fresh.view.choices[0]!.proof,fresh.value)).notice,"stale")
  assert.equal(saved(),null)
})

test("a fourth active account has a usable proof after three inactive rows, including duplicate suffixes",async()=>{
  const inactive=[100993,200993,300993].map(id=>({...first,id:"act_"+id,name:"Inactive",account_status:2}))
  for(const partial of [false,true]){
    const inventory={data:[...inactive,first]}
    const flow=partial?fixture(token,unsupported(),inventory):fixture(token,inventory)
    const {view,value}=await flow.inspect()
    assert.equal(view.choices.length,3)
    assert.deepEqual(view.choices.map(row=>row.active),[true,false,false])
    assert.equal(view.choices[0]?.name,first.name)
    assert.equal(view.choices[0]?.last,"0993")
    assert.deepEqual(view.choices.slice(1).map(row=>row.proof),["",""])
    const result=await flow.submit(view.choices[0]!.proof,value)
    assert.equal(result.notice,"saved")
    assert.equal(flow.saved()?.id,"9007199254740993")
    assert.equal((await flow.panel()).billing,grant.billing)
    assert.doesNotMatch(JSON.stringify(result),/9007199254740993|access_token|test-token/)
  }
})

const amState = "am_" + "x".repeat(40)
const ownPage = "1549294398259662"
const unda: Pilot = {...pilot,pageId:ownPage,connectedPage:{id:ownPage,name:"UNDA"}}
const valikoPage = "1508339252367474"
const valiko: Pilot = {...pilot,brandId:"valiko",pageId:valikoPage,connectedPage:{id:valikoPage,name:"Valiko AI"},
  graph:{...pilot.graph,businessId:other}}
const activeAd: AdConnection = {id:"9007199254740993",name:"Example",currency:"USD",timezone:"Asia/Tbilisi",
  status:1,businessId:business,revision:"a4766527-1056-492c-a977-000000000001",connectedAt:"2027-01-01T15:00:00Z"}
const agroAd: AdConnection = {...activeAd,id:"9007199254740995",businessId:other,name:"Agro Trade"}
const allowed = {data:{is_valid:true,app_id:unda.graph.appId,expires_at:Math.floor(Date.now()/1000)+600,scopes:["ads_management"]}}
function accountReads(account:AdConnection){
  const id="act_"+account.id
  return [{id,account_status:1},{id,user_tasks:["ADVERTISE","DRAFT","ANALYZE"]},{id,owner:account.businessId}] as const
}
const [ownStatus,ownTasks,ownOwner]=accountReads(activeAd)
function managementLog(account:AdConnection,count=5){
  const get="GET /v27.0/act_"+account.id+"?fields=id,"
  const calls=["POST /v27.0/oauth/access_token","GET /v27.0/debug_token",
    get+"account_status",get+"user_tasks",get+"owner"]
  return ["begin","consume",...calls.slice(0,count),"finish"]
}

function manageFlow(...results:unknown[]){
  return managePage(unda,activeAd,...results)
}

function managePage(brand:Pilot,linked:AdConnection,...results:unknown[]){
  const log:string[]=[]
  const expected={ownerId:brand.ownerId,brandId:brand.brandId,sessionId:session,review:false}
  const details=[brand.pageId,brand.graph.businessId,linked.id,linked.revision]
  let phase="none"
  let account:AdConnection|null={...linked}
  const never=async():Promise<never>=>{log.push("unexpected");throw Error("not part of management")}
  const db:Parameters<typeof adFlow>[3]={
    start:never,consume:never,offer:never,bind:never,disconnect:never,recheck:never,
    async connection(){return account},
    async startManagement(...args){
      assert.deepEqual(args,[expected,...details])
      log.push("begin")
      phase="pending"
      return amState
    },
    async consumeManagement(...args){
      if(phase!=="pending"||args[1]!==amState||args[5]!==linked.revision)return false
      assert.deepEqual(args,[expected,amState,...details])
      log.push("consume")
      phase="exchange"
      return true
    },
    async finishManagement(...args){
      assert.deepEqual(args,[expected,amState,...details])
      log.push("finish")
      if(phase!=="exchange"||account?.revision!==linked.revision)return false
      phase="done";return true
    }
  }
  const transport:typeof fetch=async(url,init)=>{
    const target=new URL(String(url))
    const fields=target.searchParams.get("fields")
    log.push(init?.method+" "+target.pathname+(fields?"?fields="+fields:""))
    const response=results.shift()
    if(response instanceof Error)throw response
    return Response.json(response??{})
  }
  const run=(request:Request,p=brand)=>adFlow(request,p,session,db,transport,transport)
  const view=async(value?:string,p=brand,login=session)=>(await adPanel(db,p,login,value))!
  const start=async()=>{
    const panel=await view()
    return new URLSearchParams({action:"ads_management",csrf:panel.csrf,proof:panel.management!.proof}).toString()
  }
  const finish=(params="code=secret-code",s=amState)=>run(new Request(metaOrigin+callbackPath+"?state="+s+"&"+params))
  const result=async(res:Response)=>{
    assert.equal(res.status,303)
    assert.equal(res.headers.get("location"),adReturn)
    const cookie=res.headers.get("set-cookie")!
    assert.doesNotMatch(cookie,/test-token|secret-code|900719925474099[35]|test-secret/)
    return view(receipt(cookie))
  }
  return {log,start,run,view,finish,result,replace:(next:AdConnection|null)=>{account=next}}
}

test("management requires an exact connected Page and portfolio pair, even when names match",async()=>{
  assert.equal(managementPilot(unda),true)
  assert.equal(managementPilot(valiko),true)
  for(const p of [
    {...unda,graph:valiko.graph}, {...valiko,graph:unda.graph},
    {...valiko,graph:{...valiko.graph,appId:"111"}},
    {...valiko,connectedPage:unda.connectedPage!},
    {...valiko,pageId:valikoPage+"1",connectedPage:{id:valikoPage+"1",name:"Valiko AI"}},
    {...valiko,pageId:"42",connectedPage:{id:"42",name:"RODO"}}
  ])assert.equal(managementPilot(p),false)
})

test("Valiko checks only its saved Agro Trade account and never accepts another brand's proof or receipt",async()=>{
  const scoped={data:{...allowed.data,granular_scopes:[{scope:"ads_management",target_ids:[agroAd.id]}]}}
  const m=managePage(valiko,agroAd,token,scoped,...accountReads(agroAd))
  const before=await m.view()
  assert.ok(before.management)
  const form=await m.start()
  const submit=(value:string)=>m.run(post(value,metaOrigin,before.href))
  const sibling={...valiko,brandId:"sibling"}
  const siblingProof=(await m.view(undefined,sibling)).management!.proof
  assert.equal((await submit(form.replace(before.management.proof,siblingProof))).status,403)
  for(const wrong of [activeAd,{...agroAd,id:"12345"}]){
    m.replace(wrong)
    assert.equal((await submit(form)).status,403)
  }
  assert.deepEqual(m.log,[])
  m.replace(agroAd)
  const login=await submit(form)
  assert.equal(login.status,200)
  assert.equal(new URL((await login.json()).url).searchParams.get("config_id"),adManagementConfigId)
  const response=await m.finish()
  const panel=await m.result(response)
  assert.equal(panel.management?.outcome,"verified")
  assert.deepEqual(panel.linked,before.linked)
  const value=receipt(response.headers.get("set-cookie")!)
  assert.equal((await m.view(value,sibling)).management?.outcome,null)
  assert.deepEqual(m.log,managementLog(agroAd))
})

test("UNDA requires its own signed active selection to open the separate business login",async()=>{
  const m=manageFlow()
  const form=await m.start()
  const panel=await m.view()
  assert.ok(panel.management)
  assert.notEqual(panel.management.proof,panel.linked!.unlink)
  for(const p of [pilot,{...unda,graph:{...unda.graph,businessId:other}}]){
    assert.equal((await m.view(undefined,p)).management,null)
    assert.equal((await m.run(post(form.replace(panel.csrf,adGrant(p,session)!.csrf)),p)).status,403)
  }
  const otherLogin=(await m.view(undefined,unda,"new")).management!
  for(const req of [post(form.replace(panel.management.proof,otherLogin.proof)),
    post(form.replace(panel.management.proof,panel.linked!.unlink)),post(form.replace(panel.csrf,"x".repeat(43))),
    post(form+"&id=111"),post(form+"&action=ads_read"),post(form+"&proof="+panel.management.proof),
    post(form,"https://example.invalid"),post(form.replace("ads_management","ads_read"))]){
    assert.equal((await m.run(req)).status,403)
  }
  for(const next of [null,{...activeAd,id:"1111"},{...activeAd,revision:"changed"}]){
    m.replace(next)
    assert.equal((await m.run(post(form))).status,403)
  }
  assert.deepEqual(m.log,[])
  m.replace(activeAd)
  const login=await m.run(post(form))
  assert.equal(login.status,200)
  assert.equal(login.headers.get("cache-control"),"private, no-store")
  const dest=new URL((await login.json()).url)
  assert.equal(dest.origin+dest.pathname,"https://www.facebook.com/v27.0/dialog/oauth")
  assert.deepEqual(Object.fromEntries(dest.searchParams),{client_id:unda.graph.appId,config_id:adManagementConfigId,
    state:amState,redirect_uri:metaOrigin+callbackPath,response_type:"code"})
  assert.notEqual(adManagementConfigId,adConfigId)
  assert.equal(isAdsCallback(amState),true)
  assert.equal(isAdsCallback(state),true)
  assert.equal(isAdsCallback("ig_"+amState),false)
  assert.deepEqual(m.log,["begin"])
})

test("one management check reads only the exact saved account and returns a short-lived, revision-bound result",async t=>{
  const m=manageFlow(token,allowed,ownStatus,ownTasks,ownOwner)
  const before=await m.view()
  await m.run(post(await m.start()))
  for(const invalid of [m.finish("code=x&state="+amState),m.finish("code=x&brand=other"),m.finish("code=x&panel=ads"),
    m.finish("code=x","am_"+"y".repeat(40)),m.finish("code=x","am_x")]){
    assert.equal((await invalid).status,403)
  }
  const res=await m.finish()
  const panel=await m.result(res)
  assert.equal(panel.management?.outcome,"verified")
  assert.deepEqual(panel.linked,before.linked)
  assert.deepEqual(panel.choices,[])
  assert.equal(panel.notice,null)
  assert.equal((await m.finish()).status,403)
  assert.deepEqual(m.log,managementLog(activeAd))
  assert.doesNotMatch(JSON.stringify(panel),/9007199254740993|test-token|secret-code|test-secret|ADVERTISE|a4766527/)
  const value=receipt(res.headers.get("set-cookie")!)
  assert.equal((await m.view()).management?.outcome,null)
  assert.equal((await m.view(value,unda,"other")).management?.outcome,null)
  m.replace({...activeAd,revision:"replacement"})
  assert.equal((await m.view(value)).management?.outcome,null)
  m.replace(activeAd)
  const now=Date.now()
  t.mock.method(Date,"now",()=>now+181000)
  assert.equal((await m.view(value)).management?.outcome,null)
})

test("cancel, denied scope or task, incomplete reads and a changed account cannot verify or replace a link",async()=>{
  for(const [params,inputs,outcome,count] of [
    ["error=access_denied&code=ignore",[],"cancelled",0],
    ["code=a&code=b",[],"inconclusive",0],["error_reason=unknown",[],"inconclusive",0],
    ["code=x",[new Error("test-secret")],"inconclusive",1],
    ["code=x",[token,grants],"inspection",2],
    ["code=x",[token,{data:{...allowed.data,scopes:["ads_read"]}}],"scope",2],
    ["code=x",[token,{data:{...allowed.data,is_valid:false}}],"invalid",2],
    ["code=x",[token,allowed,{error:{code:200,message:"test-token"}}],"accountAccess",3],
    ["code=x",[token,allowed,{error:{code:100}}],"accountObject",3],
    ["code=x",[token,allowed,{error:{code:10}}],"accountFeature",3],
    ["code=x",[token,allowed,{...ownStatus,id:"act_"+agroAd.id}],"account",3],
    ["code=x",[token,allowed,ownStatus,{...ownTasks,id:"act_"+agroAd.id}],"account",4],
    ["code=x",[token,allowed,ownStatus,ownTasks,{...ownOwner,id:"act_"+agroAd.id}],"account",5],
    ["code=x",[token,allowed,ownStatus,{...ownTasks,user_tasks:null}],"tasks",4],
    ["code=x",[token,allowed,ownStatus,{error:{code:200}}],"tasks",4],
    ["code=x",[token,allowed,ownStatus,{...ownTasks,user_tasks:["ANALYZE"]}],"task",4],
    ["code=x",[token,allowed,ownStatus,ownTasks,{id:ownOwner.id}],"owner",5],
    ["code=x",[token,allowed,ownStatus,ownTasks,{error:{code:200}}],"owner",5],
    ["code=x",[token,allowed,ownStatus,ownTasks,{...ownOwner,owner:Number(business)}],"account",5],
    ["code=x",[token,allowed,ownStatus,ownTasks,{...ownOwner,owner:other}],"account",5],
    ["code=x",[token,allowed,{}],"inconclusive",3]
  ] as const){
    const m=manageFlow(...inputs)
    const previous=(await m.view()).linked
    await m.run(post(await m.start()))
    const result=await m.result(await m.finish(params))
    assert.equal(result.management?.outcome,outcome)
    assert.deepEqual(result.linked,previous)
    assert.deepEqual(m.log,managementLog(activeAd,count))
    assert.equal((await m.finish()).status,403)
  }
  const m=manageFlow(token,allowed,ownStatus,ownTasks,ownOwner)
  await m.run(post(await m.start()))
  m.replace({...activeAd,revision:"replacement"})
  assert.equal((await m.finish()).status,403)
  assert.deepEqual(m.log,["begin"])
})

const arState="ar_"+"a".repeat(40)
const rodo={...valiko,brandId:"rodo",pageId:"49",connectedPage:{id:"49",name:"RODO"}}
function audienceFixture(...responses:unknown[]){
  const request={id:"d9bbd832-0123-4488-b923-153813a7fc40",createdAt:new Date().toISOString(),
    question:"არის თუ არა საკმარისი მონაცემები მოცემული აუდიტორიების შესადარებლად?",
    plan:{country:"GE",groups:[{mode:"any" as const,terms:["Tractor"]}]}}
  let current:AdConnection={...agroAd,research:request}
  let phase="none"
  const calls:string[]=[]
  const reviews:string[][]=[]
  const never=async():Promise<never>=>{calls.push("unexpected");throw Error("outside research")}
  const store:Parameters<typeof adFlow>[3]={
    start:never,consume:never,offer:never,bind:never,disconnect:never,recheck:never,
    startManagement:never,consumeManagement:never,finishManagement:never,
    async connection(){return current},
    async startAudience(scope,page,business,link){
      assert.deepEqual([scope,page,business,link],[{ownerId:rodo.ownerId,brandId:rodo.brandId,sessionId:session,review:false},
        rodo.pageId,other,current])
      phase="pending"
      return arState
    },
    async consumeAudience(scope,state,page,business,link){
      if(phase!=="pending"||scope.brandId!==rodo.brandId||page!==rodo.pageId||business!==other||state!==arState||link!==current)return false
      phase="exchanging"
      return true
    },
    async finishAudience(scope,state,page,business,link,evidence){
      if(phase!=="exchanging"||scope.brandId!==rodo.brandId||page!==rodo.pageId||business!==other||state!==arState||link!==current)return false
      phase="done"
      if(evidence)current={...current,research:{...request,evidence}}
      return true
    }
  }
  const fetchImpl:typeof fetch=async(url,options)=>{
    const path=new URL(String(url))
    calls.push(options?.method+" "+path.pathname)
    assert.equal(path.origin,"https://graph.facebook.com")
    assert.equal(options?.redirect,"manual")
    assert.equal(options?.cache,"no-store")
    if(path.pathname.endsWith("targetingsearch"))assert.equal(path.searchParams.get("q"),"Tractor")
    const result=responses.shift()
    if(result instanceof Error)throw result
    if(typeof result==="function")return result()
    return result instanceof Response?result:Response.json(result??{})
  }
  const view=(value?:string)=>adPanel(store,rodo,session,value).then(p=>p!)
  const send=(r:Request)=>adFlow(r,rodo,session,store,fetchImpl,undefined,(...args)=>reviews.push(args))
  const submit=(body:string)=>send(post(body,metaOrigin,adGrant(rodo,session)!.href))
  const params=async()=>{
    const p=await view()
    assert.ok(p.research)
    return new URLSearchParams({action:"ads_audience",csrf:p.csrf,proof:p.research.proof}).toString()
  }
  const finish=(q="code=secret-code")=>send(new Request(metaOrigin+callbackPath+"?state="+arState+"&"+q))
  const inspect=async(response:Response)=>{
    assert.equal(response.status,303)
    assert.equal(response.headers.get("location"),adReturn)
    return view(receipt(response.headers.get("set-cookie")!))
  }
  return {view,submit,params,finish,inspect,calls,reviews,request,replace:(link:AdConnection)=>{current=link}}
}
const audienceAccount={id:"act_"+agroAd.id,account_status:1,business:{id:other}}
const tractorInterest={data:[{id:"1234567",type:"interests",name:"Tractor (vehicles)"}]}
const tractorEstimate={data:[{estimate_ready:true,estimate_mau_lower_bound:249900,estimate_mau_upper_bound:294000}]}

test("RODO explicitly requests the saved research with read-only login and no management privilege",async()=>{
  const r=audienceFixture(token,grants,audienceAccount,tractorInterest,tractorEstimate)
  const form=await r.params()
  const panel=await r.view()
  assert.equal(panel.management,null)
  assert.equal(isAdsCallback(arState),true)
  assert.ok(panel.research)
  for(const wrong of [form+"&plan=another",form+"&proof=x",form.replace(panel.research.proof,panel.linked!.unlink),
    form.replace("ads_audience","ads_read"),form.replace("ads_audience","ads_management")]){
    assert.equal((await r.submit(wrong)).status,403)
  }
  for(const link of [agroAd,{...agroAd,research:{...r.request,question:"სხვა შეკითხვა"}},
    {...agroAd,research:{...r.request,createdAt:"2000-01-01T00:00:00.000Z"}},
    {...agroAd,research:{...r.request,plan:{country:"GE",groups:[{mode:"any" as const,terms:["user@invalid.example"]}]}}},
    {...agroAd,revision:"new",research:r.request},{...agroAd,id:"555",research:r.request}]){
    r.replace(link)
    assert.equal((await r.submit(form)).status,403)
  }
  r.replace({...agroAd,research:r.request})
  assert.deepEqual(r.calls,[])
  const login=await r.submit(form)
  assert.equal(login.status,200)
  const dest=new URL((await login.json()).url)
  assert.equal(dest.searchParams.get("config_id"),adConfigId)
  assert.equal(dest.searchParams.get("state"),arState)
  assert.doesNotMatch(dest.href,/Tractor|audience_research|secret-code|9007199254740995/)
  const result=await r.inspect(await r.finish())
  assert.deepEqual(r.calls,["POST /v27.0/oauth/access_token","GET /v27.0/me/permissions","GET /v27.0/act_"+agroAd.id,
    "GET /v27.0/act_"+agroAd.id+"/targetingsearch","GET /v27.0/act_"+agroAd.id+"/delivery_estimate"])
  assert.deepEqual(r.reviews,[[rodo.ownerId,rodo.brandId,agroAd.revision,r.request.id]])
  assert.equal(result.research?.evidence?.estimates[0]?.lower,249900)
  assert.equal(result.research?.evidence?.estimates[0]?.upper,294000)
  assert.equal(result.research?.outcome,"checked")
  assert.deepEqual(result.linked,panel.linked)
  assert.doesNotMatch(JSON.stringify(result),/9007199254740995|d9bbd832|1234567|test-token|secret-code|test-secret|a4766527/)
  assert.equal((await r.finish()).status,403)
})

test("expired consent, cancellation, owner mismatch or lookup failure cannot run a new review",async()=>{
  for(const [params,input,count] of [
    ["error=access_denied&code=ignore",[],0],["code=x&code=y",[],0],["code=x",[token,{data:[]}],2],
    ["code=x",[token,grants,{...audienceAccount,id:first.id}],3],
    ["code=x",[token,grants,{...audienceAccount,business:{id:business}}],3],
    ["code=x",[token,grants,{...audienceAccount,account_status:2}],3],
    ["code=x",[token,grants,unsupported(),unsupported()],4],
    ["code=x",[token,grants,audienceAccount,{error:{code:190}}],4],
    ["code=x",[token,grants,audienceAccount,new Error("private")],4]
  ] as const){
    const r=audienceFixture(...input)
    await r.submit(await r.params())
    const res=await r.inspect(await r.finish(params))
    assert.ok(res.research?.outcome||res.notice)
    assert.equal(res.check,null)
    assert.equal(res.research?.evidence,undefined)
    assert.deepEqual(r.reviews,[])
    assert.equal(r.calls.length,count)
    assert.equal((await r.finish()).status,403)
  }
  const r=audienceFixture(token,grants,unsupported(),{data:[{...first,...audienceAccount,business:undefined}]},tractorInterest,tractorEstimate)
  await r.submit(await r.params())
  assert.equal((await r.inspect(await r.finish())).research?.evidence?.estimates[0]?.status,"ready")
  assert.equal(r.calls[3],"GET /v27.0/"+other+"/owned_ad_accounts")
  assert.ok(!r.calls.some(c=>c.includes("me/adaccounts")))
})

test("replacing a link during the account check aborts before sending any audience term",async()=>{
  const r=audienceFixture(token,grants,()=>{
    r.replace({...agroAd,revision:"new",research:r.request})
    return Response.json(audienceAccount)
  })
  await r.submit(await r.params())
  assert.equal((await r.inspect(await r.finish())).notice,"stale")
  assert.equal(r.calls.length,3)
  assert.deepEqual(r.reviews,[])
})
