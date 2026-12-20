import type { Pool } from "pg"
import { readStudyStats } from "../../lib/brand/study-metrics"

type Props = {pool: Pool; user: {email: string; emailVerified: boolean}}
const format = new Intl.NumberFormat("ka-GE", {maximumFractionDigits: 2})

function Figures({items}: {items: [string, number | string][]}) {
  return <dl style={{width:"100%", margin:0}}>{items.map(([label,value]) =>
    <div key={label} className="cab-row" style={{gap:8,paddingBlock:10}}>
      <dt>{label}</dt>
      <dd style={{margin:0,fontWeight:600,fontVariantNumeric:"tabular-nums"}}>
        {typeof value==="number"?format.format(value):value}
      </dd>
    </div>
  )}</dl>
}

export async function StudyStats({pool,user}:Props) {
  const stats=await readStudyStats(pool,user)
  if (!stats) return null
  const seconds=stats.average_ms===null?"—":format.format(stats.average_ms/1000)+" წმ"
  const loading=stats.limit!==null && stats.today >= stats.limit*.8
  return <>
    <header>
      <span className="cab-tag">ადმინისტრატორი · მხოლოდ ნახვა</span>
      <h1>უფასო კვლევების სტატისტიკა</h1>
      <p>მონაცემები გროვდება უფასო ტარიფის ამოქმედებიდან. გამოწერებში აღირიცხება Flitt-ის დადასტურებული სატესტო გადახდები. დაბრუნებული თანხები გამორიცხულია.</p>
    </header>
    {loading && <p role="alert" className="cab-alert">
      {stats.today>=stats.limit! ? "დღიური ლიმიტი ამოიწურა. კვლევები განახლდება თბილისის დროით შუაღამისას." : "კვლევის დაწყების დღიური ლიმიტის 80% უკვე გამოყენებულია."}
    </p>}
    <section className="cab-panel">
      <h2>კვლევიდან გამოწერამდე</h2>
      <Figures items={[
        ["დაწყებული კვლევა",stats.started],
        ["მიმდინარე",stats.running],
        ["ხელახლა საცდელი",stats.failed],
        ["დასრულებული",stats.completed],
        ["კვლევის შემდეგ გააქტიურებული გამოწერა",stats.converted],
        ["დასრულებული კვლევის საშუალო დრო",seconds]
      ]}/>
      <p className="cab-help">თითო ანგარიში ერთხელ ითვლება. კვლევის დრო ასახავს ბოლო წარმატებულ მცდელობას.</p>
      <h3>კვლევის ხარჯი</h3>
      <p>ამ ვერსიაში კვლევა, სტრატეგია და კვირის გეგმა ფასიან AI სერვისს არ მიმართავს. მოდელის ხარჯია 0 აშშ დოლარი. სერვერისა და ქსელის ხარჯები ცალკე არ იზომება, ამიტომ სრული თვითღირებულება უცნობია.</p>
    </section>
    <section className="cab-panel">
      <h2>მეგობრის მოწვევა</h2>
      <Figures items={[
        ["გაზიარების ღილაკზე დაჭერა",stats.clicks],
        ["ბმულის კოპირება",stats.copies],
        ["მოწყობილობით გაზიარება",stats.shares],
        ["მოწვევის ბმულით შემოსვლა",stats.visits],
        ["ახალი დადასტურებული ანგარიში",stats.registered],
        ["მოწვევით მოსულთა დასრულებული კვლევა",stats.linked_studies],
        ["მოწვევით მოსულთა გამოწერა",stats.linked]
      ]}/>
      <p className="cab-help">კოპირება და მოწყობილობის მიერ გაზიარების დადასტურება ადრესატამდე მისვლას ვერ ადასტურებს. ვიზიტს თითო ბრაუზერზე 24 საათში ერთხელ ვითვლით. რეგისტრაციას ვუკავშირებთ მხოლოდ იმავე ბრაუზერიდან ამ პერიოდში შემოსულ ახალ ანგარიშს.</p>
    </section>
    <section className="cab-panel">
      <h2>დატვირთვა და განმეორებითი გამოყენება</h2>
      <Figures items={[
        ["დღეს დაშვებული მცდელობები",stats.limit===null?stats.today:stats.today+" / "+stats.limit],
        ["იმავე ბრაუზერიდან სხვა ანგარიშით",stats.repeat_browser],
        ["იმავე ქსელიდან სხვა ანგარიშით",stats.repeat_network],
        ["დროებით შეზღუდული მცდელობები",stats.slowed]
      ]}/>
      <p className="cab-help">დღე ითვლება თბილისის დროით. განმეორებით მცდელობებს წინა 24 საათს ვადარებთ და ჯამურად ვაჩვენებთ. ერთ ქსელს ან ბრაუზერს შესაძლოა სხვადასხვა ადამიანი იყენებდეს.</p>
    </section>
  </>
}
