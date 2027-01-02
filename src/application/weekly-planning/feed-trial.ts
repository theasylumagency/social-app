import { SOCIAL_CHANNELS } from "../../core/domain/operating-policy"
import type { BrandModelCall } from "../../infrastructure/models/brand-reasoning"
import type { JsonSchema } from "../../blueprints/social/brand-discovery/schemas"
import { validateSchema } from "../../blueprints/social/brand-discovery/validation"
import { regularFeedBrief, regularFeedPrinciples, regularFeedQuestion, regularFeedReview } from "../../blueprints/social/regular-feed"
import type { FeedArm, FeedPage, FeedSlate, FeedStory, FeedStrategy, FeedIntent } from "../../blueprints/social/weekly-planning/feed-trial"
import type { PostChannel } from "../../blueprints/social/weekly-planning/posts"
import { isWeek, shiftWeek } from "../dashboard/model"
import { planningDays, CALENDAR_INSTRUCTIONS } from "./idea-bank"

export type FeedBasis = {
  name: string; week: string; channels: PostChannel[]; videoPaused: boolean
  research: unknown; context: Partial<Record<PostChannel, unknown>>
}
export type FeedRole = "strategist" | "author" | "director"
export type FeedRequest = (role: FeedRole, call: BrandModelCall) => Promise<unknown>
type StrategyResponse = { strategy: FeedStrategy; intent: FeedIntent; observations: string[] }
type Nomination = { note: string }
type Choice = { keys: string[]; fresh: FeedStory[]; whyReturn: string }
const obj = (properties: Record<string,JsonSchema>) =>
  ({type:"object", properties, required:Object.keys(properties), additionalProperties:false})
const array = (items:JsonSchema, minItems:number, maxItems:number) => ({type:"array",items,minItems,maxItems})
const text = (maxLength:number, minLength=1) => ({type:"string",minLength,maxLength})
const strategySchema = obj({
  strategy:obj({audience:text(500),attention:text(500),promise:text(500),otherChannels:text(400),
    signal:text(400),uncertainty:text(400)}),
  observations:array(text(420),1,6),
  intent:obj({first:text(350),next:text(350)}),
})
const draftSchema = obj({sketches:array(text(600),8,10)})
const noteSchema = obj({note:text(1100)})
const returnReason = text(600)

function storySchema(channel:PostChannel, videoPaused:boolean) {
  const formats = ["image","carousel"]
  if (channel!=="instagram") formats.push("text")
  if (!videoPaused) {
    formats.push("video")
    if (channel!=="linkedin") formats.push("reel")
  }
  return obj({
    day:{type:"integer",minimum:1,maximum:14}, title:text(120), format:{type:"string",enum:formats},
    caption:text(channel==="instagram"?2200:3000,0), frames:array(text(650),0,10),
    keep:text(400), sound:{...text(240),type:["string","null"]}, needs:text(440),
  })
}

function problems(posts:FeedStory[], sample:boolean) {
  const issues:string[] = []
  const days = new Set<number>()
  const contents = new Set<string>()
  for(const p of posts) {
    if(!Number.isSafeInteger(p.day) || p.day<1 || p.day>14 || (sample && days.has(p.day)))
      issues.push("Use unique integer days 1–14 in the comparison sample.")
    days.add(p.day)
    const content=JSON.stringify([p.caption.trim(),...p.frames.map(f=>f.trim()),p.sound]).normalize()
    if(contents.has(content)) issues.push("Do not repeat a post.")
    contents.add(content)
    if(p.frames.some(f=>!f.trim())) issues.push("Empty scene.")
    if(p.format==="text" && (!p.caption.trim() || p.frames.length)) issues.push("A text post needs a caption and no frames.")
    if(p.format==="image" && p.frames.length!==1) issues.push("A still needs one frame.")
    if(p.format==="carousel" && p.frames.length<2) issues.push("A carousel needs two or more frames.")
    const video = p.format==="reel" || p.format==="video"
    if(video && !p.frames.length) issues.push("A film needs its scenes.")
    if(!video && p.sound!==null) issues.push("Only films carry a sound cue.")
  }
  if(sample && posts.filter(p=>p.day<=7).length!==3) issues.push("Provide three samples from each week.")
  return [...new Set(issues)]
}
function ordered(posts:FeedStory[]) {return posts.slice().sort((a,b)=>a.day-b.day)}

// A failed request should not leave an unobserved sibling writing checkpoints
// after the service records a terminal status or starts on another brand.
async function together<T>(jobs:Promise<T>[]):Promise<T[]> {
  const results=await Promise.allSettled(jobs)
  return results.map(result=>{
    if(result.status==="rejected")throw result.reason
    return result.value
  })
}

const strategyPrompt = `თქვენ ხართ მითითებული ქსელის სტრატეგი. ${regularFeedQuestion}
${regularFeedPrinciples}
გამოიკვლიეთ ადამიანების საქმიანობა შესყიდვებს შორის. რას აკეთებენ, ვინ არის მათ გვერდით, რაზე ლაპარაკობენ, ვის უთმობენ ყურადღებას? observations-ში მოიტანეთ კონკრეტული დაკვირვებები, წყარო ან მკაფიოდ მონიშნული ვარაუდი. ნუ მიაწერთ ადამიანებს მოგონილ ქცევას.
ჩამოაყალიბეთ რამდენიმე თვის სამუშაო სტრატეგია. ვინ დაგვიბრუნდება, ვისთან ვიყოფთ მის დროს, რას ვპირდებით ამ ქსელში, რას მიიღებს აქ ის, ვისაც სხვა ჩვენი გვერდიც აქვს გამოწერილი, რა ნიშნით დააკვირდებით ამას და სად არის გაურკვევლობა? სხვადასხვა გვერდს შეიძლება სხვადასხვა ადამიანი სტუმრობდეს. გაითვალისწინეთ ქსელის ნამდვილი შედეგები და მათი სიმწირე. სხვა ქსელს ჟანრს ნუ დაუწესებთ.
ცალკე, intent-ში მხოლოდ ორ მოკლე წინადადებად დაწერეთ ორი კვირის განსხვავებული სასურველი შედეგი მკითხველისთვის. თემა, ჟანრი, პერსონაჟი, რაოდენობა, ხერხი და ფორმატი ავტორის გადასაწყვეტია. კვირის მიზნები საერთო სტრატეგიაში არ შეიტანოთ.`
const author = `${regularFeedBrief}
თქვენ ამ კონკრეტული გვერდის ავტორი ხართ. ორივე კვირა წარმოიდგინეთ ერთად. თუ weeklyIntent მიიღეთ, კვირის ბოლოს მკითხველისთვის სასურველი შედეგი გაითვალისწინეთ. ცალკეული პოსტის სათქმელი დამოუკიდებლად შეარჩიეთ. თუ არ მიგიღიათ, კვირის სათქმელიცა და შედეგიც თქვენი გადასაწყვეტია. სხვისი აუდიტორიისა და კვლევის ცნობები ფონია. ახალი ამბავი, ადგილი და მოქმედება ამ ბრენდის ხასიათიდან აღმოაჩინეთ. პროდუქტის ახსნა, სარგებლიანობა, ერთგვაროვანი ფინალები, ხუმრობა და გაგრძელება სავალდებულო არ არის.
${CALENDAR_INSTRUCTIONS}`
const storyBrief = `დღე 1 პირველი ორშაბათია, დღე 14 მეორე კვირადღეა. მე-8 დღიდან იდეები წინასწარია. წარმოადგინეთ მხოლოდ მაყურებლისთვის გამზადებული პოსტის ტექსტი caption-ში. რეპლიკები ცალ-ცალკე სტრიქონზე. frames-ში თითო კადრის კონკრეტული მოქმედება, ხმა და ეკრანზე თუ ზეპირად ნათქვამი სიტყვები მათი თანმიმდევრობით. მხოლოდ ტექსტს კადრი არ ახლავს, ფოტოს ერთი აქვს, კარუსელს ორი ან მეტი. სადა, ცოცხალი ქართული, იმდენი სიტყვა, რამდენიც ამბავს სჭირდება. ტექსტის გარდა წარწერა შეიძლება ცარიელი იყოს. ფინალს ნუ ახსნით.
შიდა შენიშვნებში მიუთითეთ სათაური, keep-ში რომელი კონკრეტული დეტალის დაკარგვა გააფუჭებს ჩანაფიქრს, sound-ში მხოლოდ ვიდეოსთვის არსებითი ხმოვანი დეტალი და მისი მომენტი, სხვაგან null. needs-ში მოკლედ მიუთითეთ რა არის გამოგონილი, რა დასჭირდება შესრულებას, უფლებას, ცდას ან ფაქტის გადამოწმებას. whyReturn-ში აღწერეთ შემდეგი ჯერ კიდევ უცნობი ამბის ნახვის მიზეზი.`

// A failed call can be resumed independently. No run, placement, order, or
// publishing object is created here. Never forward the caller's DB envelope.
export async function planFeedTrial(source:FeedBasis, request:FeedRequest, a:FeedArm):Promise<FeedPage[]> {
  const {name,channels,week,videoPaused,research,context}=source
  if(!isWeek(week) || !name.trim() || !channels.length || new Set(channels).size!==channels.length ||
      channels.some(c=>!SOCIAL_CHANNELS.includes(c)) || !["open","briefed"].includes(a)) throw Error("TRIAL_SCOPE")
  const calendar = [...planningDays(week),...planningDays(shiftWeek(week,1))].map((d,i)=>({day:i+1,...d}))
  const common = (channel:PostChannel)=>({name,channel,channels,week,research,history:context[channel],calendar,videoPaused})
  async function ask<T>(role:FeedRole, step:string, prompt:string, input:unknown, schema:JsonSchema,
                        check:(x:T)=>string[]=()=>[]) {
    const validate=(v:unknown)=>{
      const errors=validateSchema(v,schema)
      return errors.length ? errors : check(v as T)
    }
    const answer=await request(role,{step:"feed_"+step,version:"feed-fortnight-v1",prompt,input,schema,validate})
    if(validate(answer).length)throw Error("TRIAL_CONTRACT")
    return answer as T
  }

  const briefs = await together(channels.map(async channel=>({
    channel, ...await ask<StrategyResponse>("strategist",channel+"_strategy",strategyPrompt,common(channel),strategySchema),
  })))
  // Explicit projections prevent accidental leaks of a second channel's goal,
  // the private weekly intent, or another author's work into first proposals.
  const strategies=briefs.map(({channel,strategy})=>({channel,strategy}))
  const pages:FeedPage[]=[]
  for(const {channel,observations,strategy,intent} of briefs) {
    const page={...common(channel),strategies,observations}
    const story=storySchema(channel,videoPaused)
    const sample=obj({posts:array(story,6,6),whyReturn:returnReason})
    const write=async(arm:FeedArm)=>{
      const input=arm==="open" ? page : {...page,weeklyIntent:intent}
      const {sketches}=await ask<{sketches:string[]}>("author",channel+"_"+arm+"_draft",
        author+"\nჯერ მოიფიქრეთ რვიდან ათამდე ერთმანეთისგან განსხვავებული მონახაზი ორი კვირისთვის. თითოეულში ერთი ხელშესახები ამბავი ან კადრი დაგვანახეთ. აქ გაჩერდით.",
        input,draftSchema,v=>new Set(v.sketches.map(t=>t.trim().normalize())).size===v.sketches.length?[]:["Do not repeat sketches."])
      const slate=await ask<FeedSlate>("author",channel+"_"+arm+"_page",author+
        "\nგადახედეთ თქვენს მონახაზებს. შეგიძლიათ ნებისმიერი მათგანი შეინარჩუნოთ, შეცვალოთ ან სხვა მოიფიქროთ. თითო კვირიდან სამ-სამი სხვადასხვა დღე და თითო პოსტი შეარჩიეთ მხოლოდ შესადარებელი ნიმუშისთვის. სიხშირეს თავად გადაწყვეტთ.\n"+
        storyBrief+"\n"+regularFeedReview,{...input,sketches},sample,v=>problems(v.posts,true))
      return {...slate,posts:ordered(slate.posts)}
    }
    const [open,briefed]=await together([write("open"),write("briefed")])
    if(!open || !briefed)throw Error("TRIAL_CONTRACT")
    const pair = a==="open" ? {A:open,B:briefed} : {A:briefed,B:open}
    const candidates = new Map<string,FeedStory>()
    const options=Object.entries(pair).map(([label,slate])=>({label,posts:slate.posts.map((post,i)=>{
      const key=label+(i+1)
      candidates.set(key,post)
      // Author justifications and branch identities are withheld from review.
      return {key,day:post.day,format:post.format,caption:post.caption,frames:post.frames,sound:post.sound}
    })}))
    const {note}=await ask<Nomination>("director",channel+"_review",regularFeedReview+
      "\nროგორც კრეატიულმა დირექტორმა დამოუკიდებლად წაიკითხეთ ორი ფიდი. კონკრეტულ ეპიზოდებზე აჩვენეთ, რა მოლოდინს აჩენს პირველი კვირა, რა იცვლება მეორე კვირაში, რა არის მოულოდნელი და სად მეორდება ერთი და იგივე ხერხი. შესთავაზეთ ავტორს ძლიერი მთლიანობა. არ მიანიჭოთ ქულები და არ გადაწეროთ სცენები.",
      {name,channel,strategy,options},noteSchema)
    const resolve=(v:Choice)=>[...v.keys.flatMap(k=>candidates.get(k)??[]),...v.fresh]
    const chosen=await ask<Choice>("author",channel+"_selection",author+"\n"+regularFeedReview+
      "\nახლა გადაწყვიტეთ რას აჩვენებთ მკითხველს. თანაბარი ნიმუშის მოთხოვნა მოიხსნა. შეგიძლიათ აირჩიოთ ერთი მთლიანი ვერსია, გააერთიანოთ ან ახალი რამ შექმნათ. დირექტორის რჩევა არჩევითია. keys-ში დააბრუნეთ უცვლელად შერჩეული პოსტების კოდები. fresh-ში მხოლოდ ახალი ან შეცვლილი პოსტები. მეორე კვირა პირველი კვირის მოლოდინს უნდა პასუხობდეს, მისი ხერხის გამეორების გარეშე. გაითვალისწინეთ შესაძლებლობები და განრიგიც. თუ პაუზა აირჩიეთ, მიზეზი whyReturn-ში განმარტეთ.\n"+storyBrief,
      {...page,options,note,production:[...candidates.entries()].map(([key,{keep,needs}])=>({key,keep,needs}))},obj({keys:array({type:"string",enum:[...candidates.keys()]},0,12),fresh:array(story,0,14),whyReturn:returnReason}),
      v=>problems(resolve(v),false))
    pages.push({channel,strategy,intent,a,open,briefed,director:note,
      selection:{posts:ordered(resolve(chosen)),whyReturn:chosen.whyReturn}})
  }
  return pages
}
