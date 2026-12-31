import type { ReactNode } from "react"
import type { GuideExcerpt, ExperienceExcerpt } from "../lib/brand/studio-model"
import type { BrandMemory } from "../blueprints/social/strategy/model"

const stages = [["before", "მანამდე"], ["during", "ამ დროს"], ["after", "შემდეგ"]] as const

export function ExperienceCases<Row extends ExperienceExcerpt>({ rows, citation }: {
  rows: readonly Row[] | undefined
  citation?: (row: Row) => ReactNode
}) {
  if (!rows?.length) return null
  return <details className={citation ? "bd-detail" : undefined}>
    <summary className={citation ? undefined : "rs-row"}>რას შეიძლება გრძნობდეს ადამიანი?{citation && <span aria-hidden="true">+</span>}</summary>
    <div className={citation ? "bd-subheading" : "rs-material"}>
      <p>წყარო აღწერს სიტუაციას. ადამიანის შესაძლო რეაქციას ვარაუდის სახით განვიხილავთ.</p>
    </div>
    <div className={citation ? "bd-audiences" : "rs-material"}>
      {rows.map((row, i) => <article key={i} className={citation ? "bd-audience" : undefined}>
        <h3>{row.person}</h3>
        <p className={citation ? "bd-audience-situation" : undefined}>{row.situation}</p>
        {citation?.(row)}
        {stages.map(([key, label]) => <div key={key}>
          <strong>{label}</strong>
          <p>{row[key] ?? "ამ ეტაპზე საკმარისი ინფორმაცია არ გვაქვს."}</p>
        </div>)}
        {row.alternative && <div className={citation ? "bd-rationale" : "rs-check"}>
          <strong>სხვა შესაძლო რეაქცია</strong><p>{row.alternative}</p>
        </div>}
      </article>)}
    </div>
  </details>
}

export function BrandMemoryGoal({ choice, workspace = false }: {
  choice: BrandMemory | null | undefined
  workspace?: boolean
}) {
  if (!choice) return null
  const Heading = workspace ? "h2" : "h3"
  return <section className={workspace ? "ws-card" : "rs-check"}>
    <Heading>სასურველი განცდა ბრენდის გახსენებისას</Heading>
    <p>{choice.desiredFeeling}</p>
    <strong>ვისთვის და რა დროს</strong>
    <p>{choice.audience}</p>
    <p>{choice.moment}</p>
    <strong>როგორ ვესაუბრებით</strong>
    <p>{choice.voice}</p>
    <details>
      <summary className={workspace ? undefined : "rs-row"}>რატომ ავირჩიეთ ეს გზა და როგორ შევამოწმებთ?</summary>
      <div className={workspace ? undefined : "rs-material"}>
        <p>{choice.reason}</p>
        <strong>როგორ გავიგებთ, რა დაამახსოვრდა ადამიანს</strong>
        <p>{choice.test}</p>
        <strong>როდის გადავხედავთ არჩევანს</strong>
        <p>{choice.reconsiderIf}</p>
      </div>
    </details>
  </section>
}


export function DecisionGuides<Row extends GuideExcerpt>({ rows, citation }: {
  rows: readonly Row[] | undefined
  citation?: (row: Row) => ReactNode
}) {
  if (!rows?.length) return null
  return <details className={citation ? "bd-detail" : undefined}>
    <summary className={citation ? undefined : "rs-row"}>რა ეხმარება ადამიანს არჩევანის გაკეთებაში?{citation && <span aria-hidden="true">+</span>}</summary>
    <div className={citation ? "bd-audiences" : "rs-material"}>
      {rows.map((row,i) => <article key={i} className={citation ? "bd-audience" : undefined}>
        <h3>{row.category}</h3>
        <p className={citation ? "bd-audience-situation" : undefined}>{row.decision}</p>
        <strong>რა განსაზღვრავს არჩევანს</strong>
        <p>{row.criteria}</p>
        {citation?.(row)}
        <strong>რა უნდა გადავამოწმოთ</strong>
        <p>{row.verify}</p>
        <strong>რას ვერ ვასკვნით ამ წყაროდან</strong>
        <p>{row.limits}</p>
      </article>)}
    </div>
  </details>
}
