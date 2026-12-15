import Link from "next/link"
import type {Pool} from "pg"
import type {Access} from "../../lib/brand/ga-link"
import type {Profile} from "../../lib/billing/workspace"
import type {Membership} from "../../lib/billing/orders"
import {siteHost} from "../../lib/brand/website"
import {SiteRequests} from "./site-requests"
import {GAReport} from "./ga-report"
import {Icon} from "../workspace/icons"
import {shift} from "../../application/analytics/brand-overview"

const profile="/cabinet?tab=brand&edit=1#profile"
const issues={
  access:"წვდომა ვერ დადასტურდა. აირჩიე Google-ის ანგარიში, რომელსაც ამ საიტის სტატისტიკის ნახვა შეუძლია.",
  setup:"კავშირის გამართვა ვერ დასრულდა. შეგიძლია დახმარება მოითხოვო.",
  temporary:"Google Analytics-ს ახლა ვერ ვუკავშირდებით. სცადე მოგვიანებით.",
  cancel:"დაკავშირება შეჩერდა. არსებული პარამეტრები შენარჩუნებულია."
}
function Start({brand,host,again}:{brand:string;host:string;again:boolean}){
  return <form method="post" action="/cabinet/brand" className="web-start">
    <input type="hidden" name="id" value={brand}/>
    <input type="hidden" name="host" value={host}/>
    <p>Google-ში აირჩიე ანგარიში, რომლითაც საიტის სტატისტიკას ნახულობ. მხოლოდ წაკითხვის უფლებას გთხოვთ. დაბრუნებისას დაადასტურე შესაბამისი საიტი.</p>
    <small>კავშირი ჯერ Google-ის სატესტო სიაში დამატებული ანგარიშებისთვისაა ხელმისაწვდომი. 7 დღის შემდეგ წვდომას ხელახლა დაადასტურებ. თუ სიაში არ ხარ, შეგიძლია ქვემოთ დახმარება მოითხოვო.</small>
    <button name="action" value="ga.start" className="cab-button">{again?"ხელახლა დაკავშირება":"Google Analytics-ის დაკავშირება"} <Icon name="arrow"/></button>
    <details><summary>რა ინფორმაციას ვკითხულობთ?</summary>
      <p>შესაბამისი დომენის მოსაძებნად Google გვაჩვენებს შენთვის ხელმისაწვდომი ანგარიშებისა და საიტების ჩამონათვალს. სტატისტიკას მხოლოდ დადასტურებული საიტიდან წავიკითხავთ. მონაცემებს და Google-ის პარამეტრებს ვერ შევცვლით.</p>
      <Link href="/privacy#part-9">მონაცემების გამოყენება →</Link>
    </details>
  </form>
}
type WebsiteProps={pool:Pool;owner:string;brand:Profile;m:Membership|null;access:Access;result:string;siteError:boolean;last:string}
export function Website({pool,owner,brand,m,access:{link,pending},result,siteError,last}:WebsiteProps){
  const host=siteHost(brand.website)
  const issue=Object.hasOwn(issues,result)?issues[result as keyof typeof issues]:""
  return <section className="cab-panel web-panel" id="website">
    <header><span className="web-logo"><Icon name="globe"/></span>
      <div><h2>ვებსაიტი და ანალიტიკა</h2><p>{host||brand.name}</p></div>
    </header>
    {siteError&&<p role="alert" className="cab-alert">მოთხოვნა ვერ შევინახეთ. გადაამოწმე ბრენდი, გამოწერა და მოთხოვნის მიმდინარე სტატუსი.</p>}
    {issue&&<p className="cab-notice" role="status">{issue}</p>}
    {result==="removed"&&!link&&<p className="cab-notice" role="status">კავშირი გაუქმებულია. UNDA-ში შენახული წვდომის გასაღები წაიშალა.</p>}
    {link&&<div className="web-live">
      <strong><Icon name="check"/>Google Analytics დაკავშირებულია</strong>
      <small>{link.name} · GA4 {link.property} · ნაკადი {link.stream}</small>
      {m&&<><GAReport brandId={brand.id} host={host} from={shift(last,-6)} to={last}/>
        <Link href="/cabinet?tab=results">სხვა პერიოდის ნახვა →</Link></>}
      <small>სატესტო წვდომა 7 დღით მოქმედებს. მის განახლებას „კავშირის მართვიდან“ შეძლებ.</small>
      <details><summary>კავშირის მართვა</summary>
        {m&&!pending&&<Start brand={brand.id} host={host} again/>}
        <form method="post" action="/cabinet/brand" className="web-start">
          <input type="hidden" name="id" value={brand.id}/>
          <input type="hidden" name="link" value={link.link}/>
          <p>გათიშვისას UNDA წაშლის ამ ბრენდისთვის შენახულ გასაღებს. სტატისტიკა Google-ში დარჩება. Google-ის ანგარიშის ნებართვების მართვა შეგიძლია <a href="https://myaccount.google.com/connections" target="_blank" rel="noreferrer">Google-შიც ↗</a>.</p>
          <button name="action" value="ga.disconnect" className="cab-tool">Google Analytics-ის გათიშვა</button>
        </form>
      </details>
    </div>}
    {m&&pending&&<form className="web-start web-picker" method="post" action="/cabinet/brand">
      <input type="hidden" name="id" value={brand.id}/>
      <input type="hidden" name="action" value="ga.choose"/>
      <input type="hidden" name="version" value={pending.version}/>
      <h3>{pending.choices.length?"რომელი საიტი დავაკავშიროთ?":"ამ დომენის შესაბამისი საიტი ჯერ ვერ ვიპოვეთ"}</h3>
      <p>{pending.choices.length?"ღილაკზე დაჭერით დაადასტურებ არჩევანს ბრენდისთვის „"+brand.name+"“.":pending.more?"Google-ის ანგარიშში კიდევ არის საიტები.":"გადაამოწმე ბრენდის დომენი, Analytics-ში მითითებული ვებსაიტის მისამართი და ამ ანგარიშის წვდომა."}</p>
      {pending.choices.map((s,i)=><button name="choice" key={s.property+"/"+s.stream} value={i} className="web-match">
        <span><b>{s.name}</b><small>{host} · GA4 {s.property} · ნაკადი {s.stream}</small></span><b>{link?"შეცვლა":"დაკავშირება"} →</b>
      </button>)}
      <div className="cab-actions">{pending.more&&<button name="choice" value="more" className="cab-tool">შემდეგ საიტებში ძებნა</button>}
        <button name="choice" value="cancel" className="cab-tool">გაუქმება</button></div>
    </form>}
    {m&&host&&!pending&&!link&&<Start brand={brand.id} host={host} again={false}/>}
    {m&&brand.site_state==="existing"&&!host&&<Link href={profile}>ანალიტიკისთვის მიუთითე საიტის მისამართი →</Link>}
    {m&&host&&!link&&!pending&&<details className="web-guide"><summary>ჯერ არ გაქვს ანალიტიკა?</summary>
      <p>საიტის მმართველს შეგიძლია ეს ინსტრუქცია გაუზიარო.</p>
      <ol><li>ბრენდის Google ანგარიშზე შეამოწმე, ხომ არ გაქვთ უკვე GA4. თუ არ გაქვთ, შექმენი და დაამატე ვებნაკადი დომენისთვის {host}.</li>
        <li>დააყენე Google-ის ტეგი საიტზე ერთხელ და გადაამოწმე საცდელი ვიზიტი რეალურ დროში.</li>
        <li>მოარგე აღრიცხვა ბრენდის მიზანს. განაცხადი წარმატებული გაგზავნისას აღრიცხე, შესყიდვა კი დადასტურებისას.</li>
        <li>ბრენდის წარმომადგენელს ამ საიტზე სტატისტიკის ნახვის უფლება მიეცი. პაროლის გაზიარება საჭირო არ არის.</li></ol>
      <a href="https://support.google.com/analytics/answer/14183469" target="_blank" rel="noreferrer">Google-ის ინსტრუქცია ↗</a>
    </details>}
    {m&&<SiteRequests pool={pool} owner={owner} brand={brand} m={m}/>}
  </section>
}
export function WebsiteNote({brand,m,linked}:{brand:Profile;m:Membership;linked:boolean}){
  const text=linked?"საიტის სტატისტიკა დაკავშირებულია. მონაცემებს მიმოხილვასა და შედეგებში ნახავ.":brand.website?
    "ვებსაიტის მთავარ გვერდს ბრენდის გასაცნობად ვიყენებთ. ვიზიტებისა და განაცხადების შესაფასებლად ანალიტიკის დაკავშირება შეგიძლია.":
    brand.site_state==="building"?"როცა ვებსაიტი მზად იქნება, აქვე დაამატე მისამართი.":
    brand.site_state==="none"?(m.access_plan==="solo"&&m.access_period==="year"?"შენი წლიური Single მოიცავს ერთი საინფორმაციო საიტის შექმნას.":"საიტის გარეშეც შეგიძლია სოციალურ ქსელებში შედეგებს დააკვირდე."):
    "თუ ვებსაიტი გაქვს, დაამატე მისი მისამართი. ეს დაგვეხმარება ბრენდის უკეთ გაცნობაში."
  return <section className="cab-panel web-note"><h2>ვებსაიტი და ანალიტიკა</h2><p>{text}</p><div className="cab-actions">
    <Link href="/cabinet?tab=connections#website">{linked?"კავშირის მართვა":brand.website?"ანალიტიკა და დახმარება":"ვებსაიტის შესაძლებლობები"} →</Link>
    <Link href={profile}>პროფილის რედაქტირება</Link>
  </div></section>
}
