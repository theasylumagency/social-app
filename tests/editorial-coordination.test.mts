import assert from "node:assert/strict"
import test from "node:test"
import { advanceEditorial, validateChannelDecision } from "../src/application/weekly-planning/editorial"
import { CALENDAR_INSTRUCTIONS } from "../src/application/weekly-planning/idea-bank"
import { editorialSharing, editorialSummary, type ChannelDecision, type Placement } from "../src/blueprints/social/weekly-planning/editorial"
import { emptyPosts } from "../src/blueprints/social/weekly-planning/posts"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { completePlanningFixture, planningFixture } from "./weekly-planning-fixture"

const decision=(posts:Placement[]):ChannelDecision=>({
  role:"გაცნობა",reason:"ნივთის მფლობელი ნაკერის მდგომარეობას ახლოდან დაინახავს.",posts,
})
const motion:Placement={
  date:"2026-09-10",format:"reel",producer:"video",ideaKey:"i1",directionKey:"d1",purpose:"interest",share:null,
  concept:"ერთი ნაკერის ორი ახლო ხედი, როცა კამერა მოძრაობს.",visualPreview:"ნაკერს ორი მხრიდან ვხედავთ.",
  signal:"ფოტოები შესაბამისი ხედებით",reaction:"გამოგზავნის ორ ფოტოს",
}
const graphic:Placement={...motion,ideaKey:"i2",format:"carousel",producer:"illustrator",
  concept:"ნაკერის ორი მხარე რვეულის ცალკე გვერდებზე.",visualPreview:"რვეულის ორ გვერდზე დაზიანების ორივე მხარე ჩანს."}

test("long Georgian explanations must finish their thought and may exceed the old limit",()=>{
  const plan=decision([motion])
  plan.reason="ა".repeat(650)
  assert.ok(validateChannelDecision(plan,null).length)
  plan.reason+=". თვითონ დაზიანების მიზეზის შესახებ დასკვნას ვერ გავაკეთებთ."
  assert.deepEqual(validateChannelDecision(plan,null),[])
})

for(const both of [true,false]) test("shared production requires two independent decisions · "+(both?"agreed":"declined"), async()=>{
  const run=await completePlanningFixture(await planningFixture())
  run.payload.production={aiVideo:true,instagramVideoStory:true,availableCredits:150,renewalAt:null,renewalConfirmed:false}
  let payload=emptyPosts()
  payload.studioReview=true
  const lead="ორი ხედის შედარებით მფლობელი მიხვდება, რომელი ფოტო გამოგვიგზავნოს."
  const description="ერთი ნაკერის ორივე მხარე ახლოდან."
  const calls:string[]=[]
  function result(call:BrandModelCall) {
    const raw=JSON.stringify(call.input)
    assert.doesNotMatch(raw,/availableCredits|renewalAt/)
    calls.push(call.step)
    switch(call.step) {
      case "weekly_editor_brief": return {creative:"ორი ხედი",channels:{facebook:"დაზიანება",instagram:"ფაქტურა"}}
      case "creative_director":
        assert.match(call.prompt,/Omni/)
        return {ideas:[{title:"ნაკერი",concept:"გადაბრუნება",condition:null},{title:"რვეული",concept:"ორი გვერდი",condition:null}]}
      case "channel_facebook_first":
        assert.ok(call.validate?.(decision([{...motion,share:"unknown"}])).length)
        assert.ok(call.validate?.(decision([{...motion,visualPreview:null}])).length)
        return {...decision([motion,graphic]),reason:"ფოტოზე ახლოდან დავაკვირდეთ ნაკერს. ".repeat(22).trim()}
      case "channel_instagram_first":
        assert.doesNotMatch(raw,/ფოტოზე ახლოდან დავაკვირდეთ/)
        return decision([{...motion,date:"2026-09-11"},graphic])
      case "director_discussion":
        assert.ok(call.prompt.includes(CALENDAR_INSTRUCTIONS))
        return {facebook:null,instagram:null}
      case "weekly_editor_coordinate": {
        const nomination=(id:string)=>({facebook:{mandatory:null,suggestion:null},
          instagram:{mandatory:null,suggestion:{note:null,sources:[{id,description}]}}})
        assert.ok(call.validate?.(nomination("instagram-1")).length)
        return both ? nomination("facebook-1") : {...nomination("facebook-1"),facebook:{mandatory:null,suggestion:{
          note:null,sources:[{id:"instagram-1",description}],
        }}}
      }
      case "channel_facebook_reply":
      case "channel_instagram_reply": {
        const {offeredSources,original}=call.input as {offeredSources:{id:string}[];original:ChannelDecision}
        assert.deepEqual(offeredSources.map(s=>s.id),[both?"facebook-1":"instagram-1","facebook-2"])
        assert.ok(call.validate?.(decision([{...graphic,share:"facebook-1"}])).length)
        return decision(original.posts.map((p,i)=>({...p,share:!both && call.step==="channel_instagram_reply" ? null : offeredSources[i]!.id})))
      }
      case "weekly_editor_confirm":
        assert.equal((call.input as {productionCoordination:{agreed:number}}).productionCoordination.agreed,both?2:0)
        return {lead,result:"დაგეგმილია ოთხი განთავსება.",comparison:"თარიღები შენარჩუნდა.",unresolved:null}
      default: throw Error("Unexpected model call "+call.step)
    }
  }
  const reason:BrandReasoner=async <T,>(call:BrandModelCall)=>result(call) as T
  for(let i=0;!payload.channelPlan&&i<12;i++) {
    await advanceEditorial(run,payload,()=>reason,async()=>[])
    payload=JSON.parse(JSON.stringify(payload))
  }
  assert.equal(calls.filter(c=>c.endsWith("_reply")).length,2)
  assert.deepEqual(editorialSharing(payload.editorial!),{proposed:2,agreed:both?2:0})
  assert.equal(payload.editorial?.confirmation?.lead,lead)
  const selected=payload.editorial!.selections!
  assert.equal(selected.c1?.share,both?description:null)
  assert.equal(selected.c1?.sourceId,both?"facebook-1":undefined)
  assert.equal(selected.c3?.sourceId,selected.c1?.sourceId)
  assert.equal(selected.c3?.date,"2026-09-11")
  assert.equal(selected.c3?.visualPreview,motion.visualPreview)
  assert.doesNotMatch(editorialSummary(payload).join(" "),/facebook-1|facebook-2/)
})
