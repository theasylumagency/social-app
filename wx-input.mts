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
 const templates = [
  {
    "code": "u",
    "goal": "15 იანვრის საჯარო გაშვებისთვის საქართველოში შევიძინოთ პოტენციური დამკვეთების პირველი წრე. 31 იანვრისთვის ბიზნესის მიზანია TARGET_RANGE გადამხდელი აბონენტი. სოციალური ქსელების წვლილი ცალკე დასადგენია.",
    "positioning": "SOCIAL_BRAND ბიზნესს სოციალური ქსელების მართვას თავიდან ბოლომდე სთავაზობს. გუნდი ბრენდის ხასიათს იცნობს, მის საქმეში პოულობს სათქმელს და შედეგების მიხედვით ცვლის გადაწყვეტილებებს. მფლობელს თავისი საქმისთვის მეტი დრო უნდა დარჩეს.",
    "change": "მფლობელმა, რომელიც გვერდის მოვლას საკუთარი ძალებით ცდილობს, SOCIAL_BRAND თავისი ბიზნესის შესაძლო გუნდად დაინახოს და გაშვებისას მის შეთავაზებას დაუბრუნდეს.",
    "facts": [
      "SOCIAL_BRAND Social იკვლევს ბრენდს, ადგენს სტრატეგიას, გეგმავს და ამზადებს მასალას, მინიჭებული უფლებების ფარგლებში აქვეყნებს და შედეგებს აანალიზებს.",
      "Single ერთი ბრენდისთვის თვეში 349 ლარი ღირს. Manager სამ ბრენდს მოიცავს და თვეში 699 ლარი ღირს.",
      "გამოქვეყნების სიხშირე მიზანს ერგება. რეკლამის ხარჯი მომსახურების ფასში არ შედის.",
      "მცირე საწარმო აუდიტორიის დაგროვებას ნულიდან იწყებს. საჯარო გაშვება 2027 წლის 15 იანვარს იგეგმება."
    ],
    "audience": [
      [
        "მცირე ბიზნესის მფლობელი საქართველოში",
        "თავად წყვეტს, ვის მიანდოს თავისი ბრენდი. საქმეში მუდმივად რაღაც ხდება, მაგრამ გვერდზე ამის მცირე ნაწილი ხვდება."
      ],
      [
        "სოციალური ქსელების მენეჯერი",
        "რამდენიმე ბრენდთან მუშაობს. ეძებს მხარდაჭერას, რომელიც სხვადასხვა დამკვეთის ინდივიდუალურ ხასიათს შეინარჩუნებს."
      ]
    ],
    "barriers": [
      "ახალ გვერდს ჯერ მოპოვებული არ აქვს იმ ადამიანების ყურადღება, რომლებიც მომსახურების ყიდვას წყვეტენ.",
      "დამკვეთს შესაძლოა ეჭვი ჰქონდეს, რომ AI მის ბიზნესს სხვებისგან ვერ გაარჩევს ან მართვაზე ისევ იმდენივე დრო დაეხარჯება."
    ],
    "proofNeeds": [
      "რამდენად ხედავს მფლობელი ნამუშევარში კონკრეტული ბიზნესის ხასიათს და მისთვის სასარგებლო პროფესიულ გადაწყვეტილებას.",
      "რა სამუშაოს გადაბარება შეუძლია მფლობელს და რაში ღირს მისთვის ყოველთვიური საფასურის გადახდა."
    ],
    "contentRoles": [
      "ჯერ უცნობი გუნდის მიმართ ინტერესის გაჩენა",
      "ნამუშევრის ხარისხით ნდობის მოპოვება",
      "მომსახურების ღირებულების გააზრება"
    ],
    "journey": "პირველი შეხვედრიდან გვერდის გაცნობამდე, შემდეგ საკუთარი ბიზნესისთვის მომსახურების განხილვა და გაშვების შემდეგ გამოწერა.",
    "commercialBridge": "გაშვებამდე დაინტერესებულ მფლობელთან მომსახურების პირობებზე საუბარი შესაძლებელია. გადახდის ეტაპი საჯარო გაშვებიდან იწყება. როგორც პირველ კონტაქტს, ისე გამოწერას თავისი წყარო აქვს.",
    "signs": [
      "გვერდზე პირველად მოსული შესაბამისი აუდიტორია, თუ გაზომვადია",
      "მომსახურებით დაინტერესებული ბიზნესის წარმომადგენელი",
      "დაინტერესებული ბიზნესის განმეორებითი კონტაქტი",
      "გადახდით დადასტურებული ახალი გამოწერა და პირველი კონტაქტის წყარო"
    ],
    "limit": "15 იანვრამდე საჯარო რეგისტრაცია და გადახდა ხელმისაწვდომად არ გამოაცხადო. საცდელი ნამუშევარი კლიენტის ისტორიად არ წარმოადგინო. კლიენტის რეალური მასალის გასაჯაროებას დასტური სჭირდება. აუდიტორიის ზრდას და გაყიდვებს წინასწარ ვერ დავპირდებით."
  },
  {
    "code": "g",
    "goal": "იანვრის ბოლომდე მოვიზიდოთ საქართველოში ტექნიკის შეძენით დაინტერესებული მყიდველები, რომლებსაც „FARM_BRAND-ის“ ცოდნა არჩევანში დაეხმარება. საბოლოო შედეგი სამუშაოსთვის შესაფერისი ტექნიკის ან ნაწილის შეძენაა.",
    "positioning": "„მშვიდი ძალა“ გამოცდილი სპეციალისტის დამოკიდებულებაა. „FARM_BRAND“ ერკვევა რეალურ სამუშაო პირობებში, არჩევანის შედეგებს წინასწარ ხედავს და მყიდველის გამოცდილებას პატივს სცემს.",
    "change": "მყიდველმა სხვადასხვა ვარიანტის შედარებისას საკუთარი საქმისთვის არსებითი განსხვავება დაინახოს და არჩევანში „FARM_BRAND-ს“ ენდოს.",
    "facts": [
      "„FARM_BRAND“ საქართველოში სასოფლო-სამეურნეო ტექნიკასა და ნაწილებს ყიდის. ასორტიმენტშია მოტობლოკები, კულტივატორები და ტუმბოები.",
      "მიწის დამუშავებისას ტექნიკის გამოყენებაზე ნიადაგი, ნაკვეთის განლაგება და სამუშაო სიგანე მოქმედებს. მორწყვისას წყლის წყარო, სიმაღლეთა სხვაობა და საჭირო მოცულობაა მნიშვნელოვანი.",
      "კომპანიას სხვა მაღაზიაც აქვს. თითოეულ მაღაზიას საკუთარი ასორტიმენტი და ფასი შეუძლია ჰქონდეს.",
      "კატალოგში ბენზინის მოტობლოკი ჰირომიკი MQ177-4, კოდი 00680, 177F ძრავითაა აღწერილი. მითითებულია 139 კგ წონა და 150–300 მმ სამუშაო სიღრმე."
    ],
    "audience": [
      [
        "ნაკვეთის მფლობელი ან მეურნე",
        "მომდევნო სამუშაოებისთვის ინვესტიციას გეგმავს და აინტერესებს, როგორ გაამართლებს შენაძენი მისი მეურნეობის პირობებში."
      ],
      [
        "ტექნიკის მოქმედი მფლობელი",
        "სურს უკვე შეძენილი ტექნიკის შესაძლებლობები გამოიყენოს და ნაწილის შერჩევისას განმეორებითი ხარჯი აირიდოს."
      ]
    ],
    "barriers": [
      "კატალოგში მსგავსი ტექნიკის შედარება რთულია, როცა გაუგებარია, რას ცვლის განსხვავება ყოველდღიურ მუშაობაში.",
      "შეუსაბამო შენაძენის ფასი ფულთან ერთად დაკარგული სამუშაო დროცაა."
    ],
    "proofNeeds": [
      "რა პრაქტიკული ცოდნით ეხმარება მაღაზია მყიდველს გადაწყვეტილების მიღებაში.",
      "რა პირობებში აქვს კონკრეტულ არჩევანს უპირატესობა და სად მთავრდება მისი სარგებელი."
    ],
    "contentRoles": [
      "პრაქტიკული გამოცდილებით ნდობის გაღრმავება",
      "ვარიანტებს შორის არჩევანის გამარტივება",
      "შესაფერისი შეთავაზების პოვნა"
    ],
    "journey": "მეურნეობის საჭიროებიდან შესაფერისი ტექნიკის შედარებამდე, შემდეგ მაღაზიის შეთავაზების განხილვა და შეძენა.",
    "commercialBridge": "მყიდველს შეუძლია „FARM_BRAND-ის“ კატალოგში გაეცნოს მისთვის საინტერესო ტექნიკას ან მაღაზიასთან განიხილოს შესაფერისი ვარიანტი. გაყიდვაში შესრულებული შეკვეთა ითვლება.",
    "signs": [
      "სოციალური ქსელიდან კატალოგის შესაბამის კატეგორიაში ან პროდუქტზე გადასვლა",
      "კონკრეტული შეთავაზებით დაინტერესება",
      "შესრულებული შეკვეთა და მისი წყარო"
    ],
    "limit": "ფასი, მარაგი, მიწოდების ვადა, ნაწილის თავსებადობა და გარანტია მიმდინარე დასტურს საჭიროებს. MQ177-4-ის სიმძლავრე, გარანტია და გამოშვების წელი ურთიერთსაწინააღმდეგოდ არის მითითებული. ამ მონაცემებს ნუ გამოიყენებ. კატალოგის მაჩვენებელი რეალურ პირობებში შედეგის გარანტია არ არის."
  },
  {
    "code": "r",
    "goal": "იანვრის ბოლომდე TOOL_BRAND ახალმა აუდიტორიამ დაიმახსოვროს როგორც ადგილი, სადაც თავისი საქმისთვის საჭირო ხელსაწყოსა და ტექნიკას იპოვის. ამ ცნობადობამ მაღაზიას ახალი მყიდველები უნდა შესძინოს.",
    "positioning": "TOOL_BRAND საქმის მკეთებელი ადამიანის მხარესაა. მისი ხასიათია მოქმედება, თვალსაჩინო შედეგი და ქართული ყოფის იუმორი. მასთან ერთად ადამიანი საკუთარი მოხერხებულობითაც სიამოვნებას იღებს.",
    "change": "როცა სახლში, ეზოში ან მეურნეობაში საქმე გამოუჩნდება, ადამიანს TOOL_BRAND და შესაფერისი ხელსაწყოს შესაძლებლობა ერთად გაახსენდეს.",
    "facts": [
      "TOOL_BRAND ახალი ქართული სავაჭრო ბრენდია. ყიდის სასოფლო-სამეურნეო ტექნიკას, ხელსაწყოებსა და ნაწილებს.",
      "rodo.ge-ზე პროდუქტის მოძებნა შესაძლებელია მოდელის ან შესასრულებელი საქმის მიხედვით.",
      "საერთო კატალოგში გვხვდება ფერმის აღჭურვილობა, ხერხები, გენერატორები, შესაწამლი აპარატები, სახელოსნოსა და მშენებლობის ხელსაწყოები. კონკრეტულ მაღაზიაში შეთავაზება შეიძლება განსხვავდებოდეს.",
      "ვალიკო გამოგონილი AI ფერმერი და TOOL_BRAND-ს ამბასადორია. ბრენდის ფერებში შავი, თეთრი და მოყვითალო მწვანეა."
    ],
    "audience": [
      [
        "სახლის, ეზოს ან ნაკვეთის პატრონი",
        "საკუთარი ხელით საქმის გაკეთება სიამოვნებს და ტექნიკურ ტერმინებზე უკეთ სასურველი შედეგი წარმოუდგენია."
      ],
      [
        "პრაქტიკოსი ხელოსანი",
        "სამუშაოს კარგად იცნობს. სიამოვნებს მოხერხებული გამოსავალი და ამჩნევს, რა შეუძლია ხელსაწყოს რეალურ საქმეში."
      ]
    ],
    "barriers": [
      "ახალ სახელს ჯერ არ ახლავს დამკვიდრებული წარმოდგენა, რას ყიდის მაღაზია.",
      "სახალისო ამბავი შეიძლება დაამახსოვრდეთ, მაგრამ ბრენდი და ხელსაწყოს დანიშნულება დაავიწყდეთ."
    ],
    "proofNeeds": [
      "რა იცვლება შემსრულებლისთვის, როდესაც შესაფერის ხელსაწყოს იყენებს.",
      "რამდენად ადვილად უკავშირებს ადამიანი დასამახსოვრებელ შედეგს TOOL_BRAND-ს და მის შეთავაზებას."
    ],
    "contentRoles": [
      "ბრენდის ცნობადობის შექმნა",
      "შესაძლებელი შედეგის მიმართ ინტერესის გაღვივება",
      "დაინტერესებული ადამიანის მაღაზიამდე მიყვანა"
    ],
    "journey": "ბრენდის აღმოჩენიდან საკუთარი საქმისთვის გამოსავლის დანახვამდე, შემდეგ შესაბამისი ხელსაწყოს მოძიება და შეძენა.",
    "commercialBridge": "მას, ვისაც საქმის გაკეთება მოუნდა, შეუძლია rodo.ge-ზე შესაბამისი საქმის ან მოდელის მიხედვით მოძებნოს პროდუქტი. მაღაზიისთვის ახალი მყიდველი და კომპანიის სხვა მაღაზიიდან გადმოსული მყიდველი ცალ-ცალკე შევაფასოთ, როცა მონაცემები გვექნება.",
    "signs": [
      "TOOL_BRAND-ს და ხელსაწყოს დანიშნულების ამოცნობა, თუ გამოხმაურებიდან ჩანს",
      "ინტერესი გამოყენების მიმართ",
      "სოციალური ქსელიდან მაღაზიის შესაბამის პროდუქტზე გადასვლა",
      "შესრულებული შეკვეთა, ახალი მყიდველი და პირველი კონტაქტის წყარო, თუ ცნობილია"
    ],
    "limit": "საერთო კატალოგი TOOL_BRAND-ს მიმდინარე მარაგს არ ადასტურებს. ფასს, მიწოდებას, თავსებადობას, გარანტიას და კონკრეტული მოდელის ხელმისაწვდომობას მიმდინარე დასტური სჭირდება. გამოგონილი პერსონაჟის ამბავი რეალურ გამოცდად არ წარმოაჩინო. მესამე მხარის მხარდაჭერა და სხვისი მასალის ხელახლა გამოყენების უფლება წინასწარ არ იგულისხმება."
  }
]
 const cases=templates.map((template,i)=>{
   const info=JSON.parse(JSON.stringify(template).replaceAll("FARM_BRAND",farm).replaceAll("SOCIAL_BRAND","UNDA").replaceAll("TOOL_BRAND",tools.toUpperCase()).replaceAll("TARGET_RANGE",target))
   const name=[live.name,farm,tools.toUpperCase()][i]
   return {...info, name, business:info.positioning, service:info.facts[0],tone:["პროფესიული, მოკლე, გულწრფელი.","მშვიდი ძალა, გამოცდილი და სანდო, პატივისცემით.","მოქმედება, კონკრეტული ნივთი და ქართული ყოფის იუმორი."][i],
      channels:i===0?[...connected]:["facebook","instagram"],
      seen:i===0?history.map(h=>h.day+" "+h.channel+" "+h.note.replace(/https?:\S+/gu,"").replace(/[\d+]{7,}/gu,"")+" (შესაძლოა ტექნიკური ცდა იყოს)."):i===1?[]:["27 დეკემბერს Facebook-ზე გამოვიდა ვალიკოს ინტერვიუ AI გვარზე და გაზიარდა გაგრძელება. ეს ერთი ამბავია. გამოხმაურება უცნობია. Instagram-ის გვერდი ახალია."] }
 })
 return cases.map(c=>{
 const brandId=c.code==="u"?live.id:"brand:"+randomUUID()
 const dossier:any=emptyDiscovery({website:"",notes:"",language:"ka"})
 const src={key:"brief",url:null,title:"საპილოტე ცდის მოკლე აღწერა",text:[c.business,c.service,...c.facts].join(" "),capturedAt:now}
 dossier.sources=[src]
 dossier.understanding={name:c.name,summary:c.name+" — "+c.business,businessModel:c.service,positioning:c.tone,valueProposition:c.positioning,offers:[{name:c.name,description:c.service,sourceKey:src.key,exactExcerpt:c.service}],
  distinctiveSignals:c.facts.map(statement=>({statement,sourceKey:src.key,exactExcerpt:statement})),audienceSignals:[],voice:{traits:[c.tone],principles:["გამართული და ბუნებრივი ქართული"],examples:[]},constraints:[c.limit,shared],openQuestions:[]}
 dossier.evidence=c.facts.map((statement,i)=>({id:randomUUID(),key:"e"+(i+1),statement,sourceKey:src.key,exactExcerpt:statement}))
 dossier.landscape={brandId,entries:c.audience.map(([name,description])=>({source:"founder",influence:"primary",audience:{id:"founder-audience:"+randomUUID(),name,description,relevantOffers:[c.name]}}))}
 dossier.envelope={id:"envelope:"+randomUUID(),complexity:"plain",assumedKnowledge:"მკითხველის საკუთარ საქმეში გამოცდილება",explanationDepth:"practical",toneRange:[c.tone],framingRules:[c.positioning],preferredStructures:[],terminologyRules:[],proofStyle:"კონკრეტული მაგალითი",ctaStyle:"ერთი რეალისტური შემდეგი ნაბიჯი",salesPressure:"moderate",inclusivityRules:[],trustMechanisms:c.facts,avoid:[c.limit,shared],rationale:c.goal}
 const basis={sessionId:randomUUID(),revision:1,confirmedAt:null,payload:dossier}
 const channels=c.channels.filter(ch=>c.code!=="u"||!policy.some(pol=>pol.channel===ch&&!pol.active))
 const proposal={objective:c.goal,rationale:c.change,horizon:"2027-01-31",reconnaissance:[],channels:channels.map(channel=>({channel,action:"continue",role:"შეაფასე დამოუკიდებლად ამოცანიდან გამომდინარე",reason:"საცდელი კვირისთვის ხელმისაწვდომი არხი"})),plan:{audienceChange:c.change,barriers:c.barriers,proofNeeds:c.proofNeeds,contentRoles:c.contentRoles,journey:c.journey,commercialBridge:c.commercialBridge,mustNotClaim:[shared,c.limit]},measurement:c.signs.map(signal=>({level:"downstream",signal,interpretation:"დაკვირვება. მიზეზშედეგობრივი კავშირი წინასწარ არ დგინდება."}))}
 const socialStrategy={id:randomUUID(),revision:1,status:"proposed",payload:{proposal,approvedAt:null,basis}}
 const production={aiVideo:true,instagramVideoStory:c.code==="u"&&live.ig&&process.env.WX_VERIFIED==="yes",availableCredits:live.wallet.available,videoCredits:30,renewalAt:p.end.toISOString(),renewalConfirmed:p.continues}
 const evidence=[...(c.code==="u"?reviews:[]),{week:"2026-12-21",reviewedAt:now,availability:"unavailable",observations:[],execution:c.seen,unknowns:[missing],businessContext:c.positioning}]
 return {code:c.code,run:{ownerId:owner,brandId,id:randomUUID(),week,version:1,status:"queued",step:"objective",error:null,leaseUntil:null,createdAt:now,updatedAt:now,payload:{basis,priority:c.goal,revisionNote:"",previousVersion:null,priorWeeks:[],plannedOn:"2026-12-27",objective:null,focus:null,directions:[],adaptation:[],experiment:null,review:null,plan:null,founderPosts:true,manualPostDrafts:true,socialStrategy,production,evidence,channelPolicies:c.code==="u"?policy:[],operatingRules:c.code==="u"?rules:[]}}}
 })
}
