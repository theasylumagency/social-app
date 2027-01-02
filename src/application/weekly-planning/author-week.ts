import type { JsonSchema } from "../../blueprints/social/brand-discovery/schemas"
import { validateSchema } from "../../blueprints/social/brand-discovery/validation"
import type { AuthorOriginal, AuthoredPost, EditorialWeek } from "../../blueprints/social/weekly-planning/editorial"
import type { PostChannel, PostFormat } from "../../blueprints/social/weekly-planning/posts"
import { isVideoFormat } from "../../blueprints/social/weekly-planning/production"
import { regularFeedBrief, regularFeedQuestion, regularFeedReview } from "../../blueprints/social/regular-feed"
import type { BrandReasoner } from "../../infrastructure/models/brand-reasoning"
import { CALENDAR_INSTRUCTIONS } from "./idea-bank"

const object = (properties:Record<string,JsonSchema>) => ({
  type:"object", additionalProperties:false, required:Object.keys(properties), properties,
})
const text = (maxLength:number,minLength=1) => ({type:"string",minLength,maxLength})
const list = (items:JsonSchema,minItems:number,maxItems?:number) =>
  ({type:"array",items,minItems,...(maxItems===undefined ? {} : {maxItems})})

export const originalFields = (channel:PostChannel) => ({
  title:text(130), caption:text(channel==="instagram"?2200:3000,0),
  frames:list(text(1400),0,20), sound:{...text(480), type:["string","null"]}, needs:text(700),
  slides:list(object({heading:text(160,0),body:text(500,0)}),0,6),
})

export function titleIssues(titles:string[]) {
  const canonical=titles.map(t=>t.normalize("NFKC").trim().toLocaleLowerCase().replace(/\s+/gu," "))
  return new Set(canonical).size===canonical.length ? [] : ["Use distinct working titles for each post on this page."]
}

export function originalIssues(post:AuthorOriginal, format:PostFormat):string[] {
  const n=post.frames.length, errors:string[]=[]
  if ((format==="story" || format==="video_story") ? post.caption!=="" : !post.caption.trim())
    errors.push("Use empty caption for stories only. Other placements require publishable copy.")
  if ((format==="text" && n!==0) || (["image","story"].includes(format) && n!==1) ||
      (format==="carousel" && (n<2 || n>6)) || (isVideoFormat(format) && !n))
    errors.push("Match the number of scenes to the placement.")
  if(post.slides.length!==(["carousel","story"].includes(format)?n:0))
    errors.push("Only story or carousel uses one public slide per frame.")
  if(!isVideoFormat(format) && post.sound!==null) errors.push("Sound cues belong to motion only.")
  if(post.frames.some(s=>!s.trim()) || post.slides.some(s=>!s.body.trim() && !(format==="carousel" && s.body==="" && s.heading==="")) )
    errors.push("Supply the actual scene and slide copy.")
  return errors
}

export const authorTask = `${regularFeedBrief}

მიიპყარით მკითხველის ყურადღება და შეინარჩუნეთ მისი ინტერესი. თქვენს განკარგულებაშია ერთი კვირა. მიეცით გვერდს საკუთარი ხასიათი. სათქმელს, თემას, ფორმას და იმას, რა უნდა დარჩეს ადამიანს, თავად ირჩევთ. გაითვალისწინეთ მკითხველი, ბრენდის საკუთარი ენა, დამტკიცებული ცნობები და რეალური ვალდებულებები. ორივე გვერდის სტრატეგია სამუშაო ვარაუდია. საკუთარი ამბის მოსაყოლად თავისუფალი ხართ. შესაძლებლობების სიის შევსება არ გევალებათ.
მკითხველს შეიძლება საერთოდ არ აინტერესებდეს, როგორ გაგრძელდება დღევანდელი ამბავი, მაგრამ ერთი სული ჰქონდეს, ხვალ რას მოვუყვებით.
${CALENDAR_INSTRUCTIONS}`

export const originalInstructions = `წარმოადგინეთ ერთი კვირის დასრულებული ფიდი ამ ქსელისთვის. ყოველი პოსტი იმ სახით გვაჩვენეთ, როგორითაც ადამიანს შეხვდება. კადრები მათი თანმიმდევრობით, მოქმედებით, რეპლიკებით, წარწერებითა და არსებითი ხმებით აღწერეთ. გაითვალისწინეთ, რომ კადრებს დამკვეთიც წაიკითხავს. წარმოების საჭიროებები და დადგმის ან გამონაგონის შესახებ შენიშვნა მხოლოდ needs-ში მოათავსეთ. მოულოდნელობა წინასწარ არ გაამჟღავნოთ. გადაამოწმეთ, რომ ჩანაფიქრი ავტორის კომენტარის გარეშეც გასაგებია.
დამკვეთის დრო გაუფრთხილდით. ჯერ გაიაზრეთ, როგორ გააცოცხლებს გუნდი თქვენს ჩანაფიქრს ხელთ არსებული, ამ მიზნისთვის ნებადართული მასალით ან საკუთარი ძალებით. გამოგონილი ამბის, იუმორისა თუ ყოფითი სცენის მოყოლა შეგვიძლია ნახატით, დადგმული კადრით ან ანიმაციითაც. კონკრეტული ნივთის ხსენება თავისთავად მის ფოტოს არ მოითხოვს. თუ ამბის ძალა სწორედ ნამდვილ ადამიანში, უნიკალურ დეტალსა ან დადასტურებულ მოვლენაშია, შეინარჩუნეთ ავთენტურობა. needs-ში აღნიშნეთ კონკრეტულად რა დაიკარგება მის გარეშე. კითხვების გარეშეც შეიძლება შესანიშნავი კვირა გამოვიდეს.
Use one of the available dates and formats. Honor an explicit requestedCount exactly, otherwise choose the number freely, including a pause. Text has no frames, image or story one, carousel 2–6, films 1–20 ordered scenes. For story and carousel put only the public words for each slide in slides, no camera directions. Use two empty strings for an intentionally wordless carousel card. Otherwise the slide needs a body. Other formats have slides=[]. Caption is required except for story and video_story, where it is empty. Sound is an optional film cue, otherwise null. The working title and needs stay private.`

type Context={
  work:EditorialWeek
  model:(role:"author"|"director")=>BrandReasoner
  research:Record<string,unknown>
  audiences:unknown
  results:unknown[]
  archive:unknown[]
  dates:string[]
  language:string
  formats:(channel:PostChannel)=>PostFormat[]
  count:(channel:PostChannel)=>number|null
  protect:(v:unknown)=>string[]
}

// One paid call per worker checkpoint. No other author's current page or
// unused idea pool enters the independent reflection, sketches or full page.
export async function advanceAuthorWeek(ctx:Context):Promise<boolean> {
  const {work,model,research,protect}=ctx
  const state=work.authorWeek
  if(!state)return false
  if(state.version!==1)throw Error("Unknown author week protocol")
  async function ask<T>(step:string,prompt:string,input:unknown,schema:JsonSchema,check?:(v:T)=>string[]) {
    function validate(value:unknown) {
      const errors=validateSchema(value,schema)
      return errors.length ? errors : [...protect(value),...(check?.(value as T) ?? [])]
    }
    const answer=await model(step==="strategy"?"director":"author")<T>({
      step:"author_week_"+step,version:"author-week-v1",prompt,input,schema,validate,
    })
    if(validate(answer).length)throw Error("MODEL_CONTRACT: incomplete author week")
    return answer
  }
  if(!state.strategies) {
    const strategy=object({audience:text(600),attention:text(550),experience:text(650),uncertainty:text(480)})
    state.strategies=await ask("strategy",regularFeedQuestion+
      "\nთითოეული მოქმედი ქსელისთვის გაიაზრეთ, ვინ შემოვა აქ თავისი სურვილით, რას საქმიანობს შესყიდვებს შორის, ვინ არის მის გვერდით, ვის უთმობს ამავე დროს ყურადღებას და რისთვის დაუბრუნდება სწორედ ამ გვერდს. ერთმა ადამიანმა ორივე ქსელი რომ ნახოს, რას აღმოაჩენს თითოეულზე? გაითვალისწინეთ დამტკიცებული აუდიტორია და ბრენდის გამოცდილება. გამოყავით ვარაუდი დაკვირვებისგან. თემის, ფინალის, ჟანრისა და კვირის სასურველი შედეგის არჩევა ავტორს დაუტოვეთ.",
      {research,active:work.active,audiences:ctx.audiences,results:ctx.results},
      object(Object.fromEntries(work.active.map(c=>[c,strategy]))))
    return true
  }
  const who=work.active.find(c=>!state.pages[c])
  if(!who)return false
  const base={research,channel:who,strategies:state.strategies,assignment:work.briefs.channels[who] || undefined,
    contentLanguage:ctx.language,previousWeek:state.previous}
  if(state.previous.length && !state.reflections[who]) {
    const {reflection}=await ask<{reflection:string}>(who+"_read",
      "წაიკითხეთ თქვენი გუნდის წინა კვირის სრული ნამუშევრები ყველა მოცემულ ქსელში. რომელ მომენტს დაიტოვებდით? რას შეცვლიდით და რატომ? შეამოწმეთ, ეთანხმება თუ არა ერთმანეთს კადრები, სიტყვები და ხმა. დაწერეთ თქვენი მოკლე სარედაქციო ჩანაწერი. გამოუქვეყნებელ ნიმუშსა და აუდიტორიის რეალურ რეაქციას ერთმანეთისგან განასხვავეთ. უცნობი შედეგი უცნობად დატოვეთ.",
      {...base,results:ctx.results},object({reflection:text(1450)}))
    state.reflections[who]=reflection
    return true
  }
  const input={...base,reflection:state.reflections[who],formats:ctx.formats(who)}
  if(!state.sketches[who]) {
    const {sketches}=await ask<{sketches:string[]}>(who+"_sketches",authorTask+
      "\nმოამზადეთ ათი განსხვავებული შემოქმედებითი მონახაზი თქვენი გვერდისთვის. ყოველ მათგანში გვაჩვენეთ თვითონ იდეა. აქ გაჩერდით.",
      input,object({sketches:list(text(950),10,10)}),v=>new Set(v.sketches.map(s=>s.normalize().trim())).size===10 ? [] : ["Use ten distinct ideas."])
    state.sketches[who]=sketches
    return true
  }
  const count=ctx.count(who)
  const story=object({date:{type:"string",enum:ctx.dates},format:{type:"string",enum:input.formats},...originalFields(who)})
  const {posts}=await ask<{posts:AuthoredPost[]}>(who+"_page",authorTask+
    "\nთქვენი მონახაზები შეგიძლიათ დატოვოთ, შეცვალოთ ან სხვა რამ მოიფიქროთ. ძველი თემების მოკლე სია მხოლოდ უნებლიე გამეორების შესამჩნევადაა.\n"+
    originalInstructions+"\n"+regularFeedReview,
    {...input,sketches:state.sketches[who],olderTopics:ctx.archive,requestedCount:count},
    object({posts:list(story,count??0,count??undefined)}),v=>{
      const seen=new Set<string>()
      return titleIssues(v.posts.map(item=>item.title)).concat(v.posts.flatMap((item,i)=>{
        const errors=originalIssues(item,item.format)
        if(i && v.posts[i-1]!.date>item.date)errors.push("Use chronological order.")
        const fingerprint=JSON.stringify([item.caption.trim(),item.frames,item.slides,item.sound]).normalize()
        if(seen.has(fingerprint)) errors.push("Duplicate post on this page.")
        seen.add(fingerprint)
        return errors
      }))
    })
  state.pages[who]=posts
  return true
}
