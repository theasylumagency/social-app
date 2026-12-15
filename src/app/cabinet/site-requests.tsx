import Link from "next/link"
import type { Pool } from "pg"
import type { Membership } from "../../lib/billing/orders"
import type { Profile } from "../../lib/billing/workspace"
import { readSiteRequests, type Offer, type Requests } from "../../lib/brand/site-requests"
import { Icon } from "../workspace/icons"

type Props={pool:Pool;owner:string;brand:Profile;m:Membership}
const names={
  site:"საინფორმაციო ვებსაიტი",
  campaign:"კამპანიის გვერდი",
  analytics:"დახმარება ანალიტიკის გამართვაში",
  estimate:"ინდივიდუალური პროექტის შეფასება"
}
const status={
  pending:"მოთხოვნა მიღებულია",
  working:"მიმდინარეობს მუშაობა",
  completed:"დასრულებულია",
  withdrawn:"მოთხოვნა გააუქმე",
  closed:"მოთხოვნა დახურულია"
}
const info={
  site:"შენი ბრენდის პროფილს დავეყრდნობით. საიტზე წარვადგენთ შენს საქმიანობას, შეთავაზებასა და საკონტაქტო ინფორმაციას. ანალიტიკასაც გავმართავთ.",
  campaign:"თუ საიტი უკვე გაქვს, წლიური Single-ის ფარგლებში წინასწარი შეთანხმებით შეგვიძლია ერთი კამპანიის გვერდი მოვამზადოთ. ეს არჩევანი საიტის შექმნის წლიურ შეთავაზებას ჩაანაცვლებს.",
  analytics:"დაგეხმარებით გავარკვიოთ, როგორ აღრიცხავს საიტი ვიზიტებსა და შენთვის მნიშვნელოვან მოქმედებებს. დამატებით ტექნიკურ სამუშაოსა და მის ფასს წინასწარ შევათანხმებთ.",
  estimate:"საიტის შექმნის, ონლაინმაღაზიის, ჯავშნების სისტემის ან სხვა ინდივიდუალური ფუნქციის ღირებულებას ცალკე შევაფასებთ. სამუშაოს დაწყებამდე პირობებს შენთან შევათანხმებთ."
}
const prompts={
  site:"რისი შეთავაზება გინდა ვიზიტორისთვის?",
  campaign:"რომელი კამპანიისთვის გჭირდება გვერდი?",
  analytics:"რას უნდა ვაკვირდებოდეთ საიტზე?",
  estimate:"რა უნდა შეეძლოს ვებსაიტს?"
}

function RequestForm({brand,offer:{kind,key}}:{brand:Profile;offer:Offer}){
  const included=kind==="site"||kind==="campaign"
  return <details className="sr-option" data-included={included}>
    <summary>
      <Icon name={included?"globe":kind==="analytics"?"results":"edit"}/>
      <span>{kind==="site"?"ვებსაიტის შექმნის მოთხოვნა":names[kind]}</span>
      <Icon name="down"/>
    </summary>
    <form className="cab-editor" action="/cabinet/brand" method="post">
      <input type="hidden" name="id" value={brand.id}/>
      <input type="hidden" name="request" value={key}/>
      <input type="hidden" name="kind" value={kind}/>
      <input type="hidden" name="action" value="site.request"/>
      <p>{info[kind]}</p>
      {included&&<p>საიტი შენ გეკუთვნის და სხვა ჰოსტინგზე მისი გადატანაც შეგიძლია. ჰოსტინგს წლიური Single-ის მოქმედების ვადით ჩვენ ვფარავთ. დომენი შენს სახელზე რეგისტრირდება და მის საფასურს ცალკე იხდი.</p>}
      <label>{prompts[kind]} <small>სურვილისამებრ · 800 სიმბოლომდე</small>
        <textarea rows={3} maxLength={800} name="note" placeholder="არ მიუთითო პაროლი ან წვდომის კოდი."/>
      </label>
      <p className="cab-help">მოთხოვნას ბრენდისთვის „{brand.name}“ შევინახავთ. სატესტო გადახდით ფასიანი სამუშაო არ დაიწყება. გამოქვეყნებამდე შენს თანხმობას დაველოდებით.</p>
      <button type="submit" className="cab-button">მოთხოვნის გაგზავნა <Icon name="arrow"/></button>
    </form>
  </details>
}

function Receipt({entry,brand}:{entry:Requests["entries"][number];brand:Profile}){
  return <div className="sr-receipt" data-status={entry.status}>
    <div className="sr-line"><strong>{names[entry.kind]}</strong>
      <span role="status">{status[entry.status]}</span>
    </div>
    <small>{entry.created_at.toLocaleDateString("ka-GE",{timeZone:"Asia/Tbilisi",day:"numeric",month:"long",year:"numeric"})}</small>
    {entry.note&&<p className="sr-note">{entry.note}</p>}
    {entry.status==="pending"&&<>
      <p className="cab-help">გუნდი შენს მოთხოვნას განიხილავს. სამუშაოს დაწყებამდე შეგიძლია მოთხოვნა გააუქმო.</p>
      <details>
        <summary>მოთხოვნის გაუქმება</summary>
        <form action="/cabinet/brand" method="post">
          <input type="hidden" name="id" value={brand.id}/>
          <input type="hidden" name="request" value={entry.id}/>
          <input type="hidden" name="action" value="site.cancel"/>
          <p className="cab-help">გაუქმდება მხოლოდ ეს მოთხოვნა. გამოწერა და კავშირები უცვლელი დარჩება.</p>
          <button className="cab-tool" type="submit">ვადასტურებ გაუქმებას</button>
        </form>
      </details>
    </>}
  </div>
}

export async function SiteRequests({pool,owner,brand,m}:Props){
  const {entries,offers,reserved}=await readSiteRequests(pool,owner,brand,m)
  const state=brand.site_state
  const here=entries.some(r=>(r.kind==="site"||r.kind==="campaign")&&["pending","working","completed"].includes(r.status))
  return <div className="site-requests">
    {entries.map(entry=><Receipt key={entry.id} entry={entry} brand={brand}/>)}
    {reserved&&!here&&<p className="cab-help">ამ წლის შეთავაზება უკვე გამოყენებულია სხვა ბრენდისთვის.</p>}
    {m.refund_requested_at?<p>თანხის დაბრუნება მიმდინარეობს. ახალ მოთხოვნას ამ ეტაპზე ვერ მივიღებთ.</p>:<>
      {state==="unknown"&&<p>პროფილში მონიშნე, გაქვს თუ არა ვებსაიტი. ამის მიხედვით შემოგთავაზებთ შემდეგ ნაბიჯს.</p>}
      {state==="building"&&<p>როცა საიტი მზად იქნება, დაამატე მისამართი ბრენდის პროფილში და ანალიტიკის დაკავშირებას შეძლებ.</p>}
      {(state==="unknown"||state==="building")&&<Link href="/cabinet?tab=brand&edit=1#profile">პროფილის შევსება →</Link>}
      {offers.some(o=>o.kind==="site")&&<div>
        <h3>შენი ბრენდის ვებსაიტი</h3>
        <p>შენი წლიური Single მოიცავს ერთი საინფორმაციო ვებსაიტის უფასოდ შექმნასა და ჰოსტინგს გამოწერის ვადით.</p>
      </div>}
      {state==="none"&&m.access_plan==="solo"&&m.access_period==="month"&&<div>
        <h3>გჭირდება ვებსაიტი?</h3>
        <p>წლიური Single-ის ამოქმედების შემდეგ ერთი საინფორმაციო ვებსაიტის შექმნა და ჰოსტინგი ფასში შევა.</p>
        <Link href="/cabinet?tab=subscription&period=year#plans">წლიური ტარიფის ნახვა →</Link>
      </div>}
      {offers.map(offer=><RequestForm key={offer.kind} offer={offer} brand={brand}/>)}
    </>}
  </div>
}
