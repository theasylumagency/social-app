// Hypothetical inputs for a read-only comparison. No customer/account records.
import {randomUUID} from "node:crypto"
import {emptyDiscovery} from "./src/blueprints/social/brand-discovery/model"
import {listChannelPolicies,listOperatingRules} from "./src/infrastructure/postgres/operating-policy-store"
import {readPrivatePlanningReviews} from "./src/infrastructure/postgres/social-strategy-store"
export const week="2026-12-28"
export async function scenarios(db,list,owner,params){
 const [target,farm,tools]=params.split(" ")
 if(!/^[1-9]-[1-9]$/.test(target)||!farm||!tools)throw Error("input required")
 const now=new Date().toISOString()
 const live=list.find(b=>b.name.trim().toLowerCase()==="unda")
 if(!live?.wallet.period)throw Error("pilot missing")
 const p=live.wallet.period, connected=new Set((live.channels||"").split(",").filter(Boolean))
 if(live.fb)connected.add("facebook")
 if(live.ig)connected.add("instagram")
 const policy=await listChannelPolicies(db,owner,live.id)
 const rules=await listOperatingRules(db,owner,live.id)
 const reviews=(await readPrivatePlanningReviews(db,owner,live.id)).filter(x=>x.week<week)
 const history=(await db.query(`SELECT channel,dt::date::text AS day,left(copy,180) AS note,measured_at IS NOT NULL AS track FROM
   (SELECT 'facebook' AS channel,p.published_at AS dt,p.message AS copy,p.measured_at FROM facebook_posts p JOIN facebook_spaces s USING(space) WHERE s.owner_id=$1 AND s.brand_id=$2 AND p.status='published'
    UNION ALL SELECT channel,updated_at,caption,measured_at FROM direct_channel_jobs WHERE owner_id=$1 AND brand_id=$2 AND state='published') x
    WHERE dt>='2026-12-07T00:00:00+04' AND dt<'2026-12-28T00:00:00+04' ORDER BY dt DESC`,[owner,live.id])).rows
 const missing="არ გვაქვს საკმარისი მონაცემები შედეგის, გაყიდვის ან აუდიტორიის ინტერესის დასადგენად. არ ჩათვალო უცნობი ნულოვან შედეგად."
 const shared="არ გამოიგონო რეალური კლიენტი, პროდუქტის გამოცდა, მტკიცებულება, ფასდაკლება ან კომერციული შედეგი. რეკლამა შეთანხმებული არ არის."
 const goods="მარაგი, ფასი, მიწოდების ვადა, თავსებადობა და გარანტია დაუზუსტებელია. არ დაჰპირდე. წარმოაჩინე კონკრეტული სამუშაო, არ დასახო გამოგონილი ტექნიკური შედეგი."
 const cases=[
 {code:"u",name:live.name,channels:[...connected],business:"მცირე ბიზნესისთვის სოციალური ქსელების მართვის AI გუნდი. საჯარო გაშვება დაგეგმილია 15 იანვარს. მანამდე საჯარო რეგისტრაციას ან გადახდას ნუ შესთავაზებ.",
 service:"ბრენდის კვლევა, დაგეგმვა, პოსტების მომზადება, უფლებამოსილების ფარგლებში გამოქვეყნება და შედეგების გაანალიზება. Single ერთი ბრენდისთვის თვეში 349 ლარია.",
 facts:["მფლობელს შეუძლია ნახოს, შეასწოროს და დაამტკიცოს ნამუშევარი.","საიტზე თიხა გამოგონილი სახელოსნოა. სტუმარს შეუძლია შეცვალოს საცდელი ტექსტი. ამ მოქმედებით არაფერი ქვეყნდება.","პოსტების რაოდენობა დამოკიდებულია მიზანზე. რეკლამის თანხა მომსახურების ფასში არ შედის."],
 tone:"პროფესიული, მოკლე, გულწრფელი. დაანახე გადაწყვეტილება კონკრეტულ სიტუაციაში.",goal:"15 იანვრის გაშვებისთვის მიიზიდე პოტენციური დამკვეთები. იანვრის ბოლომდე "+target+" გადამხდელი აბონენტი.",change:"ბიზნესის მფლობელი საკუთარ პრობლემას ამოიცნობს, დასვამს კონკრეტულ კითხვას და თავისი მასალით ან შეკითხვით დაბრუნდება.",
 audience:[["ერთი ბრენდის მფლობელი","მასალა უგროვდება, მაგრამ ვერ ასწრებს სათქმელის ჩამოყალიბებას და შედეგის გაგებას."],["სოციალური ქსელების მენეჯერი","რამდენიმე გვერდს უვლის, უნდა იცოდეს რა რჩება მის გადასაწყვეტად."]],
 signs:["ბიზნესის კონკრეტული შემთხვევა ან შეკითხვა","განმეორებითი კონტაქტი","გადამხდელი გამოწერა მხოლოდ გადახდის დადასტურებით"],limit:"არ უწოდო საცდელ ნიმუშს კლიენტის ისტორია. არ გასცე აუდიტორიის ან გაყიდვების გარანტია.",
 seen:history.map(h=>h.day+" "+h.channel+" "+h.note.replace(/https?:\S+/gu,"").replace(/[\d+]{7,}/gu,"")+" (შესაძლოა ტექნიკური ცდა იყოს, არ გაიმეორო ბრმად).")},
 {code:"g",name:farm,channels:["facebook","instagram"],business:"საქართველოში სასოფლო-სამეურნეო ტექნიკის მაღაზია. ცოდნა და ხანგრძლივი ნდობა.",service:"მოტობლოკები, კულტივატორები, ტუმბოები, ნაწილები. ადამიანმა პირობების მიხედვით უნდა შეარჩიოს ტექნიკა.",
 facts:["მიწის სამუშაოსთვის მნიშვნელოვანია ნიადაგი, რიგებს შორის თავისუფალი სივრცე და სამუშაო სიგანე.","ტუმბოს არჩევისას გასათვალისწინებელია წყლის წყარო, მანძილი და სიმაღლეთა სხვაობა.","საბურავზე წარწერა 4.00-12 თავისთავად არ ადასტურებს კონკრეტულ დისკთან თავსებადობას.","ჰირომიკი MQ177-4 ბენზინის მოტობლოკია. სიმძლავრის, გამოშვების წლის და გარანტიის ჩანაწერები ერთმანეთს ეწინააღმდეგება. სამივე გამორიცხე დაპირებებიდან."],
 tone:"მშვიდი ძალა. გამოცდილი, სანდო, პრაქტიკული, ახსნა პატივისცემით.",goal:"გაზარდე საკუთარ სამუშაოზე მორგებული არჩევანისა და გააზრებული შეძენის ალბათობა.",change:"მყიდველი აზუსტებს საკუთარ პირობებს, არჩევს შესაბამის კატეგორიას და სვამს ინფორმირებულ კითხვას.",
 audience:[["ნაკვეთის მფლობელი","იწყებს შემდეგი სეზონისთვის ტექნიკის შერჩევას. არჩევანში შეცდომის ეშინია."],["ტექნიკის მფლობელი","არსებულ ტექნიკაზე ნაწილის თავსებადობის დაზუსტება სჭირდება."]],
 signs:["კონკრეტული კითხვა საკუთარი სამუშაო პირობებით","შერჩევის გვერდის მონახულება","შესრულებული შეკვეთა"],limit:goods,seen:[]},
 {code:"r",name:tools.toUpperCase(),channels:["facebook","instagram"],business:"ახალი ქართული სავაჭრო ბრენდი. აქცენტი მოქმედებაზე, შედეგსა და საქმეში ნაცნობ იუმორზე. დამოუკიდებელი სახე.",service:"აგროტექნიკა, ხელსაწყოები და ნაწილები. საიტზე მყიდველი ეძებს მოდელს ან აღწერს გასაკეთებელ საქმეს.",
 facts:["რა გაქვს გასაკეთებელი? აქედან დავიწყოთ.","კითხვა უფასოა. ყიდვა — როცა მზად იქნები.","ფეისბუქის ქავერზე გივის ბოსტანში ყვითელი მილით ერთმანეთს უკავშირდება ღრუბელი და ტუმბო. ეს გამოგონილი სცენაა.","ვალიკო გამოგონილი AI ფერმერი და ამბასადორია. ბეღურა გამოგონილი კორესპონდენტია."],
 tone:"მოქმედება, კონკრეტული ნივთი და ქართული ყოფის იუმორი. მკითხველს არ დასცინო.",goal:"ახალი ბრენდის ცნობადობას დაუკავშირე ხელსაწყოს დანიშნულების დამახსოვრება და მიზნობრივი ინტერესი.",change:"ადამიანი ხუმრობასთან ერთად იხსენებს რით რა კეთდება, თავის საქმეს აღწერს და გამოსავალს ეძებს.",
 audience:[["სახლის ან ნაკვეთის პატრონი","საქმე იცის, მაგრამ ხელსაწყოს სახელი შეიძლება არ იცოდეს."],["პრაქტიკოსი ხელოსანი","ინტერესდება კონკრეტული ხელსაწყოს გამოყენებით."]],
 signs:["დანიშნულების ამოცნობა, არა მარტო სიცილი","გამოყენების შეკითხვა","პროდუქტზე გადასვლა და შესრულებული შეკვეთა"],limit:goods+" არ მიაწერო გამოგონილ პერსონაჟს ნამდვილ გამოცდილებას ან საინფორმაციო სააგენტოსთან კავშირს.",
 seen:["27 დეკემბერს Facebook-ზე გამოვიდა ვალიკოს ინტერვიუ AI გვარზე და გაზიარდა გაგრძელება. ეს ერთი ამბავია. გამოხმაურება უცნობია. Instagram-ის გვერდი ახალია."]}]
 return cases.map(c=>{
 const brandId=c.code==="u"?live.id:"brand:"+randomUUID()
 const dossier:any=emptyDiscovery({website:"",notes:"",language:"ka"})
 const src={key:"brief",url:null,title:"საპილოტე ცდის მოკლე აღწერა",text:[c.business,c.service,...c.facts].join(" "),capturedAt:now}
 dossier.sources=[src]
 dossier.understanding={name:c.name,summary:c.name+" — "+c.business,businessModel:c.service,positioning:c.tone,valueProposition:c.change,offers:[{name:c.name,description:c.service,sourceKey:src.key,exactExcerpt:c.service}],
  distinctiveSignals:c.facts.map(statement=>({statement,sourceKey:src.key,exactExcerpt:statement})),audienceSignals:[],voice:{traits:[c.tone],principles:["გამართული და ბუნებრივი ქართული"],examples:[]},constraints:[c.limit,shared],openQuestions:[]}
 dossier.evidence=c.facts.map((statement,i)=>({id:randomUUID(),key:"e"+(i+1),statement,sourceKey:src.key,exactExcerpt:statement}))
 dossier.landscape={brandId,entries:c.audience.map(([name,description])=>({source:"founder",influence:"primary",audience:{id:"founder-audience:"+randomUUID(),name,description,relevantOffers:[c.name]}}))}
 dossier.envelope={id:"envelope:"+randomUUID(),complexity:"plain",assumedKnowledge:"მკითხველის საკუთარ საქმეში გამოცდილება",explanationDepth:"practical",toneRange:[c.tone],framingRules:[c.change],preferredStructures:[],terminologyRules:[],proofStyle:"კონკრეტული მაგალითი",ctaStyle:"ერთი რეალისტური შემდეგი ნაბიჯი",salesPressure:"low",inclusivityRules:[],trustMechanisms:c.facts,avoid:[c.limit,shared],rationale:c.goal}
 const basis={sessionId:randomUUID(),revision:1,confirmedAt:null,payload:dossier}
 const channels=c.channels.filter(ch=>c.code!=="u"||!policy.some(pol=>pol.channel===ch&&!pol.active))
 const proposal={objective:c.goal,rationale:c.change,horizon:"2027-01-31",reconnaissance:[],channels:channels.map(channel=>({channel,action:"continue",role:"შეაფასე დამოუკიდებლად ამოცანიდან გამომდინარე",reason:"საცდელი კვირისთვის ხელმისაწვდომი არხი"})),plan:{audienceChange:c.change,barriers:c.audience.map(a=>a[1]),proofNeeds:[c.limit],contentRoles:[c.change],journey:c.change,commercialBridge:c.goal,mustNotClaim:[shared,c.limit]},measurement:c.signs.map(signal=>({level:"downstream",signal,interpretation:"დაკვირვება. მიზეზშედეგობრივი კავშირი წინასწარ არ დგინდება."}))}
 const socialStrategy={id:randomUUID(),revision:1,status:"proposed",payload:{proposal,approvedAt:null,basis}}
 const production={aiVideo:true,instagramVideoStory:c.code==="u"&&live.ig&&process.env.WX_VERIFIED==="yes",availableCredits:live.wallet.available,videoCredits:30,renewalAt:p.end.toISOString(),renewalConfirmed:p.continues}
 const evidence=[...(c.code==="u"?reviews:[]),{week:"2026-12-21",reviewedAt:now,availability:"unavailable",observations:[],execution:c.seen,unknowns:[missing],businessContext:c.limit}]
 return {code:c.code,run:{ownerId:owner,brandId,id:randomUUID(),week,version:1,status:"queued",step:"objective",error:null,leaseUntil:null,createdAt:now,updatedAt:now,payload:{basis,priority:c.goal+" "+c.limit,revisionNote:"",previousVersion:null,priorWeeks:[],plannedOn:"2026-12-27",objective:null,focus:null,directions:[],adaptation:[],experiment:null,review:null,plan:null,founderPosts:true,manualPostDrafts:true,socialStrategy,production,evidence,channelPolicies:c.code==="u"?policy:[],operatingRules:c.code==="u"?rules:[]}}}
 })
}
