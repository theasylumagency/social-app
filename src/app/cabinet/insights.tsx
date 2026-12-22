import { SOCIAL_CHANNEL_NAMES } from "../../core/domain/operating-policy"
import type { Pool } from "pg"
import Link from "next/link"
import { cabinetRecommendations } from "../../infrastructure/postgres/cabinet-insights-store"
import { CabinetInsightForm } from "./insights-form"

type Props = { brandId: string; owner: string; week: string; pool: Pool; strategy: boolean }

export async function CabinetInsights({ brandId, owner, week, pool, strategy }: Props) {
  // A failure in this supplementary panel must not hide an existing plan.
  const items = await cabinetRecommendations(pool, owner, brandId, week).catch(() => null)
  if (!strategy && !items?.length) return null
  return <section className="cab-insights" aria-label="აუდიტორია და მომართვები">
    {items === null && <p role="status">დამატებითი მონაცემების წაკითხვა დროებით ვერ მოხერხდა.</p>}
    {!!items?.length && <article>
      <h2>{strategy ? "რას გვიჩვენებს მიმოწერა და სტატისტიკა?" : "რას გავითვალისწინებთ ამ კვირაში?"}</h2>
      <p>ბოლო რვა კვირის ჩანაწერები · {strategy ? "მოქმედი სტრატეგია უცვლელია." : "ეს რჩევები შენახულ გეგმას არ ცვლის."}</p>
      {items.map(item => <div key={item.channel}>
        <h3>{SOCIAL_CHANNEL_NAMES[item.channel]}</h3>
        {item.logged !== null && <p>მომართვები · {item.logged} &nbsp; პასუხს ელოდება · {item.pending}</p>}
        {!!item.places.length && <p>მიმდევრების წამყვანი მდებარეობები ({item.asOf}) · {item.places.join(" / ")}</p>}
        {item.advice.map(tip => <p key={tip}>{tip}</p>)}
      </div>)}
      {items.some(i => i.places.length) && <p>მდებარეობა მიმდევრებს აღწერს. ენის შესარჩევად მიმოწერას დავაკვირდეთ, ბაზრის შესაფასებლად კი შეძენის შესახებ კითხვებს.</p>}
      {items.some(i => i.logged) && <p>თითოეული საუბარი ცალკე შევაფასოთ. აღვნიშნოთ, რა დაეხმარა ადამიანს შემდეგი ნაბიჯის გადადგმაში.</p>}
      {strategy ? <details>
        <summary>როდის ღირს რეკლამის გამოცდა?</summary>
        <p>ცდისთვის წინასწარ შევარჩიოთ აუდიტორია, მასალა და ერთი კონკრეტული შედეგი, მაგალითად დათვალიერების თხოვნა. მოწონებების მინიმუმის ლოდინი საჭირო არ არის. გაშვებამდე უნდა შეთანხმდეს ხარჯის ზღვარი, დასრულების თარიღი და შეჩერების პირობა. თქვენი თანხმობის გარეშე რეკლამა არ გაეშვება.</p>
      </details> : <Link href="/cabinet?tab=strategy#cab-insight-form">ჩანაწერების მართვა →</Link>}
    </article>}
    {strategy && <CabinetInsightForm brandId={brandId}/>}
  </section>
}
