import assert from "node:assert/strict"
import test from "node:test"
import { JSDOM } from "jsdom"
import { autopilotView, type AutoItem, type AutoPanel } from "../src/infrastructure/web/autopilot-view"
import { channelView, type ChannelScreen } from "../src/infrastructure/web/channel-view"
import type { Job } from "../src/infrastructure/postgres/channel-store"

const endpoint = "/api/meta/trial?panel=channels&brand=brand%3Aunda"
const base: AutoPanel = {
  mode: "manual", revision: "rev1", online: true, username: "unda_pro", brandName: "UNDA", email: false, items: [],
}
function item(id: string, state: AutoItem["state"], extra: Partial<AutoItem> = {}): AutoItem {
  return { id, state, title: id, reason: null, jobId: "job-" + id, week: "2026-12-28",
    due: new Date("2026-12-28T14:00:00Z"), ...extra }
}
function view(changes: Partial<AutoPanel> = {}, csrf = "token") {
  const html = autopilotView({ ...base, ...changes }, endpoint, csrf)
  return JSDOM.fragment(html)
}
function forms(doc: ParentNode, action: string) {
  return [...doc.querySelectorAll<HTMLInputElement>(`input[name=action][value="${action}"]`)].map(i => i.form!)
}
const field = (form: ParentNode, name: string) => form.querySelector<HTMLInputElement>(`input[name="${name}"]`)!

const decision=item("one","held",{reason:"გადაამოწმე ფასი და ვადა.",title:"საცდელი შეთავაზება",canApprove:true,
  approvalRevision:"one-version"})
const draft:Job={id:decision.jobId!,kind:"carousel",channel:"instagram",label:"@unda_pro",caption:"პირველი ფოტო და მეორე ფოტო",
  destination_id:"12",source_reel:null,state:"draft",created_at:decision.due,updated_at:decision.due,
  approved_at:null,media_id:null,container_id:null,permalink:null,results:null,measured_at:null}
function preview(changes:Partial<ChannelScreen>={},settings:Partial<AutoPanel>={},approvalCsrf="one-csrf") {
  const panel:AutoPanel={...base,mode:"auto",items:[decision],...settings}
  return JSDOM.fragment(channelView({brandId:"brand:unda",expected:"unda_pro",pageName:"UNDA",available:true,connected:true,
    stories:false,csrf:"manual-csrf",confirm:"",reels:[],visuals:[],jobs:[],job:draft,slots:2,notice:"",managed:true,
    autopilot:{panel,csrf:"panel-token",approvalCsrf},...changes}))
}

test("a held post is linked to its own preview and excluded from both bulk approval and acknowledgement",()=>{
  const doc=view({mode:"weekly",items:[decision,item("two","review"),item("three","queued")]})
  const held=doc.querySelector("#item-one")!
  assert.match(held.textContent,/შენს დასტურს ელოდება/)
  assert.match(doc.textContent!,/დანარჩენი პოსტები განრიგს მიჰყვება/)
  assert.equal(held.querySelector("a")?.getAttribute("href"),endpoint+"&id=job-one")
  assert.equal(forms(doc,"auto_approve").length,0)
  assert.equal(forms(doc,"auto_ack").length,0)
  assert.equal(field(forms(held,"auto_cancel")[0]!,"item").value,"one")
  assert.equal(held.closest(".ap-week"),null)
  assert.deepEqual([...doc.querySelectorAll(".ap-week article")].map(a=>a.id),["item-two"])
  assert.equal(doc.querySelector("#item-three small")?.textContent,"დაგეგმილია")
})

test("approval shows frozen assets and text before confirmation, scoped to one job, item, owner and time",()=>{
  for(const mode of ["auto","weekly"] as const){
    const doc=preview({},{mode})
    const [approval]=forms(doc,"auto_approve")
    assert.ok(approval)
    assert.equal(approval.getAttribute("action"),endpoint)
    assert.equal(approval.method,"post")
    assert.equal(field(approval,"job").value,"job-one")
    assert.equal(field(approval,"item").value,"one")
    assert.equal(field(approval,"revision").value,"one-version")
    assert.equal(field(approval,"csrf").value,"one-csrf")
    assert.equal(approval.checkValidity(),false)
    assert.equal(field(approval,"confirm").value,"yes")
    field(approval,"confirm").checked=true
    assert.equal(approval.checkValidity(),true)
    assert.match(approval.textContent,/@unda_pro/)
    assert.match(approval.textContent,/მხოლოდ ამ პოსტის დამტკიცება/)
    assert.equal(doc.querySelector("#autopilot time")?.getAttribute("datetime"),decision.due.toISOString())
    assert.match(doc.querySelector("#autopilot")!.textContent,/18:00 · თბილისი/)
    assert.match(doc.querySelector(".warn")!.textContent,/გადაამოწმე ფასი და ვადა/)
    assert.equal(doc.querySelector(".caption")!.textContent,draft.caption)
    assert.deepEqual([...doc.querySelectorAll("img")].map(i=>i.getAttribute("src")),[0,1].map(i=>endpoint+"&id=job-one&slot="+i))
    assert.ok(doc.querySelector(".caption")!.compareDocumentPosition(approval)&4)
    assert.equal(field(forms(doc,"auto_cancel")[0]!,"csrf").value,"panel-token")
    for(const action of ["approve","publish","auto_stop","auto_set","auto_week","auto_ack"])
      assert.equal(forms(doc,action).length,0)
  }
})

test("missing access, incomplete preview, wrong item and unresolved non-editorial holds cannot be approved",()=>{
  const blocked=[
    preview({slots:1}),preview({connected:false}),preview({managed:false}),preview({},{online:false}),
    preview({},{mode:"manual"}),preview({job:{...draft,label:"@other"}}),preview({job:{...draft,state:"waiting"}}),
    preview({},{items:[{...decision,jobId:"job-two"}]}),preview({},{items:[{...decision,canApprove:false}]}),
    preview({},{items:[{...decision,state:"unknown"}]}),preview({},{items:[{...decision,approvalRevision:""}]}),
    preview({},{items:[{...decision,reason:null}]}),preview({},{},""),
  ]
  for(const doc of blocked)assert.equal(forms(doc,"auto_approve").length,0)
})

test("manual by default, with separate explicit consent and verified owner email opt-in", () => {
  const doc = view()
  const panel = doc.querySelector("#autopilot")!
  assert.match(panel.querySelector(".ap-mode")!.textContent, /თითოეულ პოსტს შენ ამტკიცებ/)
  assert.equal(panel.querySelector("details")!.open, false)
  assert.equal(panel.querySelector("input:checked"), null)
  assert.equal(forms(panel, "auto_stop").length, 0)
  const settings = forms(panel, "auto_set")[0]!
  assert.equal(settings.checkValidity(), false)
  const auto = settings.querySelector<HTMLInputElement>("input[value=auto]")!
  auto.checked = true
  assert.equal(settings.checkValidity(), false)
  const confirm = field(settings, "confirm")
  assert.equal(confirm.value, "yes")
  confirm.checked = true
  assert.ok(settings.checkValidity())
  assert.equal(field(settings, "email").checked, false)
  assert.equal(field(settings, "email").value, "yes")
  const details = settings.closest("details")!
  for (const expected of ["@unda_pro", "Instagram", "18:00", "პირადი მონახაზები", "მოქმედი სტრატეგიის",
    "კარუსელებს", "Reel", "პოსტის დამტკიცება არ დაგჭირდება", "ფაქტი", "შენი გადაწყვეტილება",
    "კაბინეტში", "მფლობელის დადასტურებულ მისამართზე", "რეკლამას არ ჩავრთავთ"]) {
    assert.ok(details.textContent.includes(expected), expected)
  }
  assert.ok(settings.querySelector(".ap-rules")!.compareDocumentPosition(confirm) & 4)
})

test("stop is immediate, with queued times in Tbilisi and individual cancel before sending only", () => {
  const doc = view({ mode: "auto", username: "@unda_pro", email: true, items: [
    item("p", "published"), item("s", "sending"), item("q", "queued"), item("c", "cancelled"),
  ] })
  assert.doesNotMatch(doc.textContent!, /@@unda_pro/)
  assert.match(doc.querySelector(".ap-mode")!.textContent, /ავტოპილოტი ჩართულია/)
  const stop = forms(doc, "auto_stop")[0]!
  assert.equal(stop.closest("details"), null)
  assert.ok(stop.checkValidity())
  const settings = forms(doc, "auto_set")[0]!
  assert.ok(settings.querySelector("input[value=auto]:checked"))
  assert.ok(field(settings, "email").checked)
  assert.equal(field(settings, "confirm").checked, false)
  assert.match(settings.textContent, /შეტყობინების პარამეტრის შეცვლა რიგს შეინარჩუნებს/)
  const cancel = forms(doc, "auto_cancel")
  assert.deepEqual(cancel.map(f => field(f, "item").value), ["q"])
  const article = cancel[0]!.closest("article")!
  assert.match(article.querySelector("time")!.textContent, /28 დეკემბერი, 2026, 18:00 · თბილისი/)
  assert.equal(article.querySelector("a")!.getAttribute("href"), endpoint + "&id=job-q")
  assert.equal(doc.querySelectorAll("details:not(.ap-settings) article").length, 2)
})

test("weekly approval includes visible ready previews for one week and needs its own consent", () => {
  const doc = view({ mode: "weekly", items: [
    item("c", "review", { week: "2027-01-04", due: new Date("2027-01-04T14:00:00Z") }),
    item("b", "review", { due: new Date("2026-12-31T14:00:00Z") }),
    item("a", "review"), item("q", "queued"), item("h", "held", { reason: "შეამოწმე ფაქტი" }),
  ] })
  const weeks = forms(doc, "auto_week")
  assert.deepEqual(weeks.map(w => field(w, "week").value), ["2026-12-28", "2027-01-04"])
  for (const week of weeks) {
    const confirm = field(week, "confirm")
    assert.equal(week.checkValidity(), false)
    assert.equal(confirm.value, "yes")
    assert.match(week.textContent, /ახალი პოსტები ცალკე დასტურს დაელოდება/)
    assert.equal(week.closest("details"), null)
  }
  const first = weeks[0]!
  assert.deepEqual([...first.closest(".ap-week")!.querySelectorAll("article a")].map(a => a.getAttribute("href")),
    [endpoint + "&id=job-a", endpoint + "&id=job-b"])
  field(first, "confirm").checked = true
  assert.ok(first.checkValidity())
  assert.equal(weeks[1]!.checkValidity(), false)
  assert.equal(forms(doc, "auto_set")[0]!.checkValidity(), false)
})

test("invalid reviews, an offline channel, or a missing token cannot approve or activate", () => {
  for (const extra of [{ reason: "შესამოწმებელია" }, { jobId: null }, { due: new Date(NaN) }, { week: "bad" }]) {
    const doc = view({ mode: "weekly", items: [item("x", "review", extra)] })
    assert.equal(forms(doc, "auto_week").length, 0)
  }
  const items = [item("x", "review")]
  for (const mode of ["manual", "auto"] as const) assert.equal(forms(view({ mode, items }), "auto_week").length, 0)
  const offline = view({ mode: "weekly", online: false, items })
  for (const action of ["auto_set", "auto_week"]) assert.equal(forms(offline, action).length, 0)
  for (const action of ["auto_stop", "auto_cancel"]) assert.equal(forms(offline, action).length, 1)
  assert.equal(view({ mode: "weekly", items }, "").querySelector("form"), null)
  assert.equal(view({ mode: "weekly", items, revision: "" }).querySelector("form"), null)
})

test("holds and uncertain sends stay visible, with an actionable link and acknowledgement only", () => {
  const doc = view({ items: [
    item("h", "held", { jobId: null, reason: "დაადასტურე ფასი" }), item("u", "unknown"),
  ] })
  const notices = forms(doc, "auto_ack")
  assert.deepEqual(notices.map(f => field(f, "item").value), ["h", "u"])
  for (const ack of notices) {
    assert.equal(ack.closest("details"), null)
    assert.equal(ack.closest("article")!.querySelectorAll("form").length, 1)
  }
  const hold = notices[0]!.closest("article")!
  assert.match(hold.textContent, /დაადასტურე ფასი/)
  assert.equal(hold.querySelector("a")!.getAttribute("href"), "/cabinet?tab=week&week=2026-12-28")
  const unknown = notices[1]!.closest("article")!
  assert.match(unknown.textContent, /მოთხოვნას აღარ გავიმეორებთ/)
  assert.equal(unknown.querySelector("a[target]")!.getAttribute("href"), "https://www.instagram.com/unda_pro/")
  assert.match(doc.textContent!, /შეტყობინების დახურვა პოსტს არ გამოაქვეყნებს/)
})

test("untrusted copy and identifiers cannot inject markup or change form and preview destinations", () => {
  const payload = '\"><img src=x onerror=alert(1)>&\'&id=oops'
  const doc = view({ mode: "auto", username: payload, brandName: payload, revision: payload, items: [
    item(payload, "unknown", { title: payload, reason: payload, jobId: payload }),
    item("q", "queued"),
  ] }, payload)
  assert.equal(doc.querySelector("script,img,[onerror],a[target]"), null)
  assert.equal(doc.querySelector(".ap-title")!.textContent, payload)
  assert.equal(field(forms(doc, "auto_ack")[0]!, "item").value, payload)
  assert.equal(doc.querySelector(".ap-held a")!.getAttribute("href"), endpoint + "&id=" + encodeURIComponent(payload))
  for (const form of doc.querySelectorAll("form")) {
    assert.equal(form.getAttribute("action"), endpoint)
    assert.equal(form.method, "post")
    assert.equal(field(form, "revision").value, payload)
    assert.equal(field(form, "csrf").value, payload)
  }
  for (const path of ["https://bad.test" + endpoint, "//bad.test" + endpoint, endpoint + "&brand=other"]) {
    assert.equal(autopilotView(base, path, "token"), "")
  }
})
