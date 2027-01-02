import { regularFeedPilot } from "../src/blueprints/social/regular-feed"
import { test } from "node:test"
import { editorPreparation } from "../src/lib/brand/editor-preparation"
import { preparationView } from "../src/application/weekly-planning/preparation"
import assert from "node:assert/strict"
import type { BrandModelCall, BrandReasoner } from "../src/infrastructure/models/brand-reasoning"
import { consultWeeklyEditor } from "../src/application/weekly-planning/editor-dialogue"
import type { PostsBatch } from "../src/blueprints/social/weekly-planning/posts"
import { planningFixture, completePlanningFixture } from "./weekly-planning-fixture"
import { scheduleFixture, copyFixture } from "./weekly-posts-fixture"

async function example() {
  const run=await completePlanningFixture(await planningFixture())
  const outline=scheduleFixture()
  for(const p of outline.posts) p.channels=p.channels.slice(0,1)
  outline.posts[1]!.creativeDirectionKey="c2"
  const copies=Object.fromEntries(outline.posts.map((p,i)=>["p"+(i+1),{variants:[{...copyFixture().variants[0]!,caption:p.title}]}]))
  const batch:PostsBatch={
    runId:run.id,status:"ready",step:"ready",error:null,leaseUntil:null,approvedAt:null,updatedAt:run.updatedAt,
    payload:{studioReview:true,studioReviewed:true,outline,copies,repairs:1,
      editorial:{active:["facebook"],briefs:{creative:"PRIVATE",channels:{}},videoPaused:false,first:{},replies:{},
        selections:{c2:{purpose:"trust",directionKey:"d2",format:"image",producer:"illustrator",date:"2026-09-09",ideaKey:null,
          share:null,concept:"ორი ხედი",reaction:"შეადარებს ფოტოებს",signal:"შეკითხვა",visualPreview:"ორი ფოტო ერთმანეთის გვერდით."}}},
      review:{summary:"შემოწმდა",issues:[{postKey:"p3",severity:"blocking",message:"დასაზუსტებელია."}]},
      preparationEvidence:{proof:{by:"owner",at:run.createdAt,text:"PRIVATE RECEIPT",revision:"r1"}}},
  }
  return {run,batch}
}

const answer={decision:"answer",reply:"ამ გადაწყვეტილების მიზეზი ჩანაწერში არ ჩანს.",duration:"once",instruction:"",directions:[],assignments:[]}
const pass={result:"pass",response:""}
const target={postKey:"p2",fields:["caption"],brief:"აღწერისთვის დატოვე ერთი შეკითხვა."}
const edit={...answer,decision:"change",reply:"გთავაზობ უფრო მოკლე ვარიანტს.",instruction:"მეორე პოსტის ტექსტი უფრო მოკლე იყოს.",assignments:[target]}
const request={history:[],postKey:"p2",question:"ტექსტი ცოტა შეამოკლე."}
function model(results:unknown[],calls:BrandModelCall[]=[]):BrandReasoner {
  return async <T,>(c:BrandModelCall)=>{
    calls.push(c)
    assert.ok(results.length,"Unexpected call "+c.step)
    return results.shift() as T
  }
}

test("weekly editor sees the correct original concept, brief and copy, keeps a question informational and a clarification scoped",async()=>{
  const {run,batch}=await example()
  const before=structuredClone(batch)
  const calls:BrandModelCall[]=[]
  const result=await consultWeeklyEditor(run,batch,{...request,question:"რატომ შეიცვალა ჩანაფიქრი?",history:[
    {id:"1",stage:"outline",postKey:"p2",status:"done",question:"აქ რა იქნება?",reply:"ორი ფოტო."},
    {id:"2",stage:"copy",postKey:"p1",status:"done",question:"PRIVATE OTHER",reply:"OTHER"},
  ]},model([answer],calls))
  assert.deepEqual(result,{decision:"answer",reply:answer.reply})
  assert.equal(calls.length,1)
  const input=JSON.stringify(calls[0]!.input)
  for(const token of ["ორი ფოტო ერთმანეთის გვერდით.","ორი ხედი","აქ რა იქნება?",batch.payload.outline!.posts[1]!.visual.description,"შეფასების ნაბიჯი 2"])
    assert.ok(input.includes(token))
  assert.doesNotMatch(input,/PRIVATE|შეფასების ნაბიჯი 1|შეფასების ნაბიჯი 3/)
  assert.deepEqual(batch,before)
  for(const decision of ["clarify","strategy"] as const)
    assert.equal((await consultWeeklyEditor(run,batch,request,model([{...answer,decision}]))).decision,decision)
})

test("a locked week keeps the same conversation open for feedback and questions without commissioning edits",async()=>{
  const {run,batch}=await example()
  const before=structuredClone({run,batch})
  const feedback={decision:"answer",reply:"ტექსტის შემოკლების თხოვნა ამ საუბარში ჩაიწერა. არსებული ვერსია უცვლელია."}
  const calls:BrandModelCall[]=[]
  const reason=model([feedback,{decision:"answer",reply:answer.reply}],calls)
  const locked={...request,editable:false}
  assert.deepEqual(await consultWeeklyEditor(run,batch,locked,reason),feedback)
  const followUp=await consultWeeklyEditor(run,batch,{...locked,question:"რატომ შეარჩიეთ ეს ტექსტი?",history:[
    {id:"1",stage:"copy",postKey:"p2",status:"done",question:request.question,reply:feedback.reply},
  ]},reason)
  assert.deepEqual(followUp,{decision:"answer",reply:answer.reply})
  assert.deepEqual(calls.map(c=>c.step),["weekly_editor_dialogue","weekly_editor_dialogue"])
  assert.ok(JSON.stringify(calls[1]!.input).includes(request.question))
  for(const call of calls){
    const input=call.input as {locked:boolean;placements:{allowed:string[]}[]}
    assert.equal(input.locked,true)
    assert.deepEqual(input.placements.map(p=>p.allowed),[[]])
    assert.deepEqual(call.schema.required,["decision","reply"])
    assert.ok(call.validate?.(edit).length)
    assert.ok(call.validate?.({...feedback,decision:"change"}).length)
  }
  assert.deepEqual({run,batch},before)
})

test("approval always overrides edit permissions and rejects injected changes before asking an author",async()=>{
  const {run,batch}=await example()
  const calls:BrandModelCall[]=[]
  const reason=model([edit,edit],calls)
  await assert.rejects(consultWeeklyEditor(run,{...batch,approvedAt:run.updatedAt},{...request,editable:true},reason),/INVALID_EDITOR_REPLY/)
  await assert.rejects(consultWeeklyEditor({...run,status:"approved"},batch,request,reason),/INVALID_EDITOR_REPLY/)
  assert.deepEqual(calls.map(c=>c.step),["weekly_editor_dialogue","weekly_editor_dialogue"])
})

test("one author, one proposed caption, independent readback, other placements and all receipts unchanged",async()=>{
  const {run,batch}=await example()
  const before=structuredClone(batch)
  const calls:BrandModelCall[]=[]
  const revised={caption:"რა ჩანს ფოტოზე?"}
  const result=await consultWeeklyEditor(run,batch,request,model([edit,revised,pass],calls))
  assert.deepEqual(calls.map(c=>c.step),["weekly_editor_dialogue","post_writer_p2","weekly_editor_check"])
  assert.ok(!JSON.stringify(calls[1]!.input).includes(request.question))
  assert.ok(!JSON.stringify(calls[1]!.input).includes("შეფასების ნაბიჯი 3"))
  assert.deepEqual(batch,before)
  before.payload.copies.p2!.variants[0]!.caption=revised.caption
  assert.deepEqual(result.payload,before.payload)
  assert.equal(result.preview?.[0]?.text,revised.caption)
  assert.equal(result.permanent,false)
})

async function goalOnlyWeek(){
  const {run,batch}=await example()
  const plan=run.payload.plan!
  run.payload.plan={...plan,contentDirections:[{...plan.contentDirections[0]!,direction:plan.objective.objective}]}
  const post={...batch.payload.outline!.posts[1]!,directionKey:"d1"}
  batch.payload.outline!.posts=(["facebook","instagram"] as const).map(channel=>({
    ...structuredClone(post),channels:[{channel,reason:"ერთი ჩანაფიქრის არხზე მორგება"}],
  }))
  batch.payload.editorial!.selections!.c2!.directionKey="d1"
  batch.payload.editorial!.active=["facebook","instagram"]
  batch.payload.copies={
    p1:{variants:[{...copyFixture().variants[0]!,caption:"რა ჩანს პირველ ფოტოზე?"}]},
    p2:{variants:[{...copyFixture().variants[1]!,caption:"ორი ხედიდან რომელი გვიჩვენებს დაზიანებას?"}]},
  }
  batch.payload.review!.issues=[]
  return {run,batch}
}

test("a goal-only week keeps its dated Facebook and Instagram placements editable without offering d1 as a direction",async()=>{
  for(const key of ["p1","p2"]){
    const {run,batch}=await goalOnlyWeek()
    const before=structuredClone({run,batch})
    const calls:BrandModelCall[]=[]
    const patch={caption:"რომელ კუთხეს აირჩევდი გადასაღებად?"}
    const change={...edit,assignments:[{...target,postKey:key}]}
    const result=await consultWeeklyEditor(run,batch,{...request,postKey:key},model([change,patch,pass],calls))
    const input=calls[0]!.input as {directions:unknown[];placements:{date:string}[]}
    assert.deepEqual(input.directions,[])
    assert.doesNotMatch(JSON.stringify(input),/"d1"/)
    assert.deepEqual(input.placements.map(p=>p.date),["2026-09-09"])
    assert.deepEqual(calls.map(c=>c.step),["weekly_editor_dialogue","post_writer_"+key,"weekly_editor_check"])
    assert.deepEqual((calls[2]!.input as {directions:unknown[]}).directions,[])
    assert.equal(result.decision,"change")
    assert.deepEqual({run,batch},before)
    before.batch.payload.copies[key]!.variants[0]!.caption=patch.caption
    assert.deepEqual(result.payload,before.batch.payload)
  }
})

test("a goal-only week still rejects an unknown direction or invalid schedule and protects the objective",async()=>{
  const {run,batch}=await goalOnlyWeek()
  const changed={directionKey:"d1",direction:"ახალი თემა",purpose:"ახალი მიზანი",rationale:"სხვა მიზეზი"}
  await assert.rejects(consultWeeklyEditor(run,null,{history:[],question:request.question},
    model([{...edit,assignments:[],directions:[changed]}])),/INVALID_EDITOR_REPLY/)
  for(const invalid of [{directionKey:"d2"},{dayOffset:3}]){
    const broken=structuredClone(batch)
    Object.assign(broken.payload.outline!.posts[0]!,invalid)
    const before=structuredClone(broken)
    const calls:BrandModelCall[]=[]
    const result=await consultWeeklyEditor(run,broken,request,model([edit,{caption:"რომელ კუთხეს აირჩევდი გადასაღებად?"}],calls))
    assert.equal(result.decision,"clarify")
    assert.equal(result.payload,undefined)
    assert.ok(!calls.some(c=>c.step==="weekly_editor_check"))
    assert.deepEqual(broken,before)
  }
})

test("editor blocks cross-post edits, role escalation, leaked notes, and invalid input without changing a draft",async()=>{
  const {run,batch}=await example()
  const before=structuredClone(batch)
  for(const verdict of [
    {...edit,assignments:[{...target,postKey:"p1"}]},
    {...edit,duration:"standing"},
    {...edit,assignments:[{...target,fields:["script"]}]},
    {...edit,assignments:[{...target,brief:request.question}]},
    {...answer,assignments:[target]},
  ]) await assert.rejects(consultWeeklyEditor(run,batch,request,model([verdict])),/INVALID_EDITOR_REPLY/)
  await assert.rejects(consultWeeklyEditor(run,batch,{...request,postKey:"p002"},model([])),/EDITOR_UNKNOWN_POST/)
  await assert.rejects(consultWeeklyEditor(run,batch,request,model([edit,{caption:"სათაური",channel:"linkedin"}])),/INVALID_EDITOR_REPLY/)
  const no=await consultWeeklyEditor(run,batch,request,model([edit,{caption:"პროდუქტი უკვე გვაქვს."},{result:"clarify",response:"მარაგი დადასტურებულია?"}]))
  assert.deepEqual(no,{decision:"clarify",reply:"მარაგი დადასტურებულია?"})
  assert.deepEqual(batch,before)
})

test("outline scene revision leaves the original concept, source and all other placements intact",async()=>{
  const {run,batch}=await example()
  batch.status="running"
  batch.step="writing"
  batch.payload.studioPause=true
  batch.payload.copies={}
  const patch={visual:{preview:"დაზიანების ახლო ხედი.",description:"დახატე დაზიანების ახლო ხედი.",frames:["ახლო ხედი"]}}
  const v={...edit,assignments:[{...target,fields:["visual"],brief:"დაზიანება ახლო ხედით გამოყავი."}]}
  const changed=await consultWeeklyEditor(run,batch,{...request,question:"სურათზე უფრო მკაფიოდ ჩანდეს დაზიანება."},model([v,patch,pass]))
  assert.equal(changed.payload?.editorial?.selections?.c2?.visualPreview,patch.visual.preview)
  assert.equal(changed.payload?.editorial?.selections?.c2?.concept,"ორი ხედი")
  assert.deepEqual(changed.payload?.outline?.posts[0],batch.payload.outline?.posts[0])
  assert.equal(changed.payload?.outline?.posts[1]?.visual.source,"illustrative")
  assert.equal(changed.payload?.outline?.posts[1]?.visual.description,patch.visual.description)
  assert.notEqual(batch.payload.outline!.posts[1]!.visual.description,patch.visual.description)
  assert.deepEqual(changed.payload?.copies,{})
})

test("week-wide assignment revises only selected copies, while the plan can hold future preferences and retain IDs",async()=>{
  const {run,batch}=await example()
  const scope={history:[],question:"პირველი და მესამე დავამოკლოთ."}
  const v={...edit,assignments:["p1","p3"].map(postKey=>({...target,postKey}))}
  const result=await consultWeeklyEditor(run,batch,scope,model([v,{caption:"პირველი ხედი"},{caption:"კიდევ ერთი ხედი"},pass]))
  assert.deepEqual(result.payload?.copies.p2,batch.payload.copies.p2)
  assert.equal(result.payload?.copies.p3?.variants[0]?.caption,"კიდევ ერთი ხედი")
  const first={directionKey:"d1",direction:"დაზიანების ნიშნები",purpose:"მომხმარებელი დაინახავს დეტალებს",rationale:"აღწერა მარტივდება"}
  const input={history:[],question:"მომავალშიც უფრო ხშირად ვილაპარაკოთ დაზიანებებზე."}
  const plan=await consultWeeklyEditor(run,null,input,model([{...edit,duration:"standing",assignments:[],directions:[first]},pass]))
  assert.equal(plan.plan?.contentDirections[0]?.id,run.payload.plan!.contentDirections[0]?.id)
  assert.equal(plan.plan?.contentDirections[0]?.direction,first.direction)
  assert.deepEqual(plan.plan?.contentDirections.slice(1),run.payload.plan!.contentDirections.slice(1))
  assert.equal(plan.permanent,true)
  assert.equal(plan.payload,undefined)
})

async function photoFixture() {
  const {run,batch}=await example()
  const selections=batch.payload.editorial!.selections!
  for(const [i,key] of ["p1","p2"].entries()){
    const post=batch.payload.outline!.posts[i]!
    const channel=i===0 ? "instagram":"facebook"
    post.channels=[{channel,reason:"მყიდველის შეკითხვა"}]
    batch.payload.copies[key]!.variants[0]!.channel=channel
    post.creativeDirectionKey="c"+(i+1)
    post.visual.source="client_original"
    post.visual.kind="photo"
    post.visual.producer="photographer"
    selections[post.creativeDirectionKey]={...selections.c2!,producer:"photographer",sourceId:"instagram-1",share:"PRIVATE SHARED"}
  }
  const material={mode:"unavailable" as const,postKeys:["p1","p2"],text:"გთხოვ, გაგვიზიარე ამ ნივთის ფოტოები.",
    website:true,images:[{label:"საერთო ხედი",page:"https://example.org/item"}],uploaded:0}
  const req={history:[],question:"ფოტოები არ გვაქვს.",material}
  const change={...edit,instruction:"მოამზადე შესავსები დამხმარე ბარათი.",mediaPlan:"illustration",
    assignments:material.postKeys.map(postKey=>({postKey,fields:["visual"],brief:"აღწერისთვის გამოიყენე ცარიელი ველები."}))}
  const drawing={visual:{preview:"შესავსები ბარათი.",description:"მარტივი სქემა ორი ველით.",frames:["სათაური და ორი ცარიელი ველი"]}}
  const assessment={...pass,assessments:material.postKeys.map(postKey=>({postKey,scene:"educational",source:"independent",claims:"none"}))}
  return {run,batch,material,req,change,drawing,assessment}
}

test("a shared missing photo allows one reviewed illustrative proposal covering only the requested placements",async()=>{
  const {run,batch,req,change,drawing,assessment}=await photoFixture()
  const original=structuredClone(batch)
  const calls:BrandModelCall[]=[]
  const decision=await consultWeeklyEditor(run,batch,req,model([change,drawing,drawing,assessment],calls))
  assert.deepEqual(batch,original)
  assert.equal(decision.permanent,false)
  assert.equal(decision.preview?.length,2)
  assert.deepEqual(decision.payload?.copies,batch.payload.copies)
  assert.deepEqual(decision.payload?.review,batch.payload.review)
  assert.deepEqual(decision.payload?.preparationEvidence,batch.payload.preparationEvidence)
  assert.deepEqual(decision.payload?.outline?.posts[2],batch.payload.outline?.posts[2])
  assert.equal(calls[0]!.step,"weekly_editor_dialogue")
  assert.equal(calls[3]!.step,"weekly_editor_check")
  for(const [i,post] of decision.payload!.outline!.posts.slice(0,2).entries()){
    assert.equal(post.visual.kind,"graphic")
    assert.equal(post.visual.producer,"illustrator")
    assert.equal(post.visual.source,"illustrative")
    assert.equal(post.format,batch.payload.outline?.posts[i]?.format)
    assert.equal(post.visual.frames.length,batch.payload.outline?.posts[i]?.visual.frames.length)
    assert.equal(decision.payload?.editorial?.selections?.[post.creativeDirectionKey!]?.share,change.instruction)
  }
  assert.doesNotMatch(JSON.stringify(calls[0]?.input),/შეფასების ნაბიჯი 3|PRIVATE SHARED/)
  assert.doesNotMatch(JSON.stringify(calls[1]?.input),/example.org|ფოტოები არ გვაქვს/)
  assert.match(JSON.stringify(calls[3]?.input),/შესავსები ბარათი/)
})

test("website and upload choices give context, not inspection or licence authority, and no other post enters the conversation",async()=>{
  const {run,batch,req,material}=await photoFixture()
  for(const mode of ["website","upload"] as const){
    const calls:BrandModelCall[]=[]
    const observation="მინიატურაზე ზედა მხარე არ ჩანს."
    const result=await consultWeeklyEditor(run,batch,{...req,material:{...material,mode,...(mode==="upload"?{observation,uploaded:1}:{})}},model([{...answer,mediaPlan:"original"}],calls))
    assert.deepEqual(result,{decision:"answer",reply:answer.reply})
    assert.equal(calls.length,1)
    const input=JSON.stringify(calls[0]!.input)
    assert.match(input,/საერთო ხედი/)
    assert.match(input,/example.org/)
    assert.equal(input.includes(observation),mode==="upload")
    assert.doesNotMatch(input,/შეფასების ნაბიჯი 3|PRIVATE/)
    assert.match(calls[0]!.prompt,/REDUCED contact sheet/)
  }
})

test("unrelated, duplicate, narrowed or standing assignments cannot override the material scope",async()=>{
  const {run,batch,req,material,change}=await photoFixture()
  for(const postKeys of [[],["p2","p2"],["p1","p3"],["p3","p77"]])
    await assert.rejects(consultWeeklyEditor(run,batch,{...req,material:{...material,postKeys}},model([])),/EDITOR_UNKNOWN_MATERIAL/)
  for(const v of [
    {...change,duration:"standing"},
    {...change,assignments:change.assignments.slice(0,1)},
    {...change,assignments:[target,change.assignments[0]]},
    {...change,assignments:[change.assignments[0],{...change.assignments[1],postKey:"p3"}]},
    {...change,mediaPlan:"none"},
  ])await assert.rejects(consultWeeklyEditor(run,batch,req,model([v])),/INVALID_EDITOR_REPLY/)
})

test("an educational source change cannot counterfeit a factual example or remove a proof requirement",async()=>{
  const {run,batch,req,change,drawing,assessment}=await photoFixture()
  const before=structuredClone(batch)
  const unsafe=await consultWeeklyEditor(run,batch,req,model([change,drawing,drawing,
    {...assessment,assessments:assessment.assessments.map(a=>a.postKey==="p2"?{...a,source:"original"}:a)}]))
  assert.equal(unsafe.decision,"clarify")
  assert.equal(unsafe.payload,undefined)
  assert.deepEqual(batch,before)
  batch.payload.outline!.posts[0]!.brief.job="ნახატზე იპოვე მხატვრის ხელმოწერა"
  const eligible:BrandModelCall[]=[]
  await consultWeeklyEditor(run,batch,req,model([{...answer,mediaPlan:"original"}],eligible))
  assert.match(JSON.stringify(eligible[0]!.input),/"canReframe":false/)
  await assert.rejects(consultWeeklyEditor(run,batch,req,model([change])),/INVALID_EDITOR_REPLY/)
})

test("a failed shared specialist or readback returns a non-executing alternative without a partial draft",async()=>{
  const {run,batch,req,change,drawing}=await photoFixture()
  const untouched=structuredClone(batch)
  for(const results of [[change,drawing,null],[change,drawing,drawing,null]]) {
    const result=await consultWeeklyEditor(run,batch,req,model(results))
    assert.equal(result.decision,"clarify")
    assert.match(result.reply,/უცვლელია/)
    assert.equal(result.payload,undefined)
    assert.equal(result.preview,undefined)
    assert.deepEqual(batch,untouched)
  }
})

test("a revised video line comes with a reviewed edit timeline while the approved version stays intact", async()=>{
  const {run,batch}=await example()
  const post=batch.payload.outline!.posts[1]!
  post.format="reel"
  post.visual={kind:"video",source:"illustrative",aspectRatio:"9:16",description:"კარი",frames:["შესასვლელი"]}
  const selection=batch.payload.editorial!.selections!.c2!
  selection.format="reel"
  selection.producer="video"
  const draft=batch.payload.copies.p2!.variants[0]!
  draft.script="რომელი კარი?"
  draft.onScreenText=[]
  draft.frames=[]
  const cut={script:draft.script,onScreenText:[],treatment:"ღია კარი",segments:[{seconds:9,action:"კარი იღება.",speech:draft.script}],titleTimes:[]}
  batch.payload.editorial!.scripts={p2:cut}
  const task={...edit,assignments:[{...target,fields:["script"]}]}
  const line="საით წავიდეთ?"
  const patch={script:line,edit:{segments:[{seconds:6,action:"კარი იღება.",speech:line,soundCue:"კარის ჭრიალი."}],titleTimes:[],treatment:cut.treatment}}
  const proposed=await consultWeeklyEditor(run,batch,request,model([task,patch,pass]))
  assert.equal(proposed.payload?.editorial?.scripts?.p2?.segments?.[0]?.speech,line)
  assert.equal(proposed.payload?.editorial?.scripts?.p2?.segments?.[0]?.soundCue,"კარის ჭრიალი.")
  assert.match(proposed.preview![0]!.text,/6 წმ/u)
  assert.equal(batch.payload.editorial!.scripts!.p2!.segments![0]!.seconds,9)
  await assert.rejects(consultWeeklyEditor(run,batch,request,model([task,{...patch,script:"სხვა სიტყვები."},pass])))
})

test("a shared drawn puzzle offers a separate, fully reviewed proposal and preserves the original",async()=>{
  const {run,batch,req,change,assessment}=await photoFixture()
  for(const post of batch.payload.outline!.posts.slice(0,2)) {
    post.brief={job:"ნახატზე იპოვე მოკლე ბილიკი",takeaway:"რომელი გზა მიდის სახლთან?",points:[],mustNotSay:[]}
    post.visual={...post.visual,kind:"graphic",producer:"illustrator",description:"გამოგონილი ეზოს ნახატი ზემოდან, თავსატეხი ბილიკებით",frames:["მთლიანი ეზო და ორი ბილიკი"]}
  }
  const original=structuredClone(batch)
  const request=editorPreparation(preparationView(run,batch.payload,[]),batch,run).requests[0]!
  assert.equal(request.photo?.illustration,regularFeedPilot)
  if(!regularFeedPilot) return
  assert.match(request.text,/თავსატეხისთვის ილუსტრაცია/)
  assert.doesNotMatch(request.text,/მოწყობილობ|საერთო ხედი/)
  const drawing={visual:{preview:"ორი ბილიკი მიდის სახლამდე.",description:"დახატული გამოგონილი ეზო ზემოდან, თავსატეხი ორი ბილიკით.",frames:["ერთი ბილიკი პირდაპირ სახლამდე მიდის, მეორე ღობეს უვლის."]}}
  const proposal={...req,question:"შემომთავაზეთ ილუსტრაცია.",material:{...req.material,mode:"illustration" as const}}
  const calls:BrandModelCall[]=[]
  const result=await consultWeeklyEditor(run,batch,proposal,model([change,drawing,drawing,assessment],calls))
  for (const call of calls.slice(1,3)) {
    assert.match(call.prompt,/Describe the composition positively/)
    const refusal=call.validate!({visual:{...drawing.visual,frames:["An actual model in a photo"]}})
    assert.ok(refusal.some(e=>e.includes("self-contained puzzle")))
    assert.ok(!refusal.some(e=>e.includes("Use client_original")))
  }
  assert.equal(result.preview?.length,2)
  assert.equal(result.payload?.outline?.posts[0]?.visual.source,"illustrative")
  assert.deepEqual(batch,original)
  const unsafe={...assessment,assessments:assessment.assessments.map(a=>a.postKey==="p1"?{...a,claims:"requiresProof"}:a)}
  assert.equal((await consultWeeklyEditor(run,batch,proposal,model([change,drawing,drawing,unsafe]))).payload,undefined)
  assert.deepEqual(batch,original)
})

test("a separate puzzle preview cannot itself unlock existing originals or a mixed group",async()=>{
  const {run,batch}=await photoFixture()
  const posts=batch.payload.outline!.posts.slice(0,2)
  for(const post of posts){
    const selection=batch.payload.editorial!.selections![post.creativeDirectionKey!]!
    selection.producer="illustrator"
    selection.visualPreview="ზემოდან დახატული ბაღი, რუკაზე დამალული მინიშნებით."
    post.brief={job:"იპოვე სურათზე მეორე გზა",takeaway:"ორი გასასვლელი",points:[],mustNotSay:[]}
    post.visual={...post.visual,kind:"graphic",producer:"illustrator",description:"საერთო ხედი. ფოტო არ დაურთო.",frames:["ორი გასასვლელი"]}
  }
  const requests=()=>editorPreparation(preparationView(run,batch.payload,[]),batch,run).requests
  assert.equal(requests()[0]?.photo?.illustration,regularFeedPilot)
  assert.ok(posts.every(p=>p.visual.source==="client_original"))
  posts[1]!.visual.description="რეალური პროდუქტის ფოტო"
  assert.equal(requests()[0]?.photo?.illustration,false)
})
