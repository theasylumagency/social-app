import Link from "next/link"
import { generationPerCredit } from "../../application/admin-console/credit-cost"
import { CreditCost } from "./credit-cost"
import { imageAmount, type ImageAmount, type ImageBucket, type ImageSummary } from "../../application/admin-console/image-costs"
import type { MonthCosts } from "../../infrastructure/postgres/admin-console-store"

function amount(value: ImageAmount) {
  if (!value) return "—"
  const number = (n: number) => n > 0 && n < 0.0001 ? "<0.0001" : n.toFixed(4)
  return (value.incomplete ? "≥ " : "") + (value.gel === null ? "$" + number(value.usd) : number(value.gel) + "\u00a0₾")
}

function Cells({ row }: { row: ImageBucket }) {
  return <>
    <td data-label="ცდა" className="num">{row.calls}{row.unknown > 0 && <small data-bad>უცნობი ხარჯი · {row.unknown}</small>}</td>
    <td data-label="მიწოდებული" className="num">{row.delivered}</td>
    <td data-label="პოსტში" className="num">{row.untracked ? "—" : row.used}</td>
    <td data-label="ხარჯი" className="num">{amount(imageAmount(row))}</td>
    <td data-label="ერთ მიწოდებულზე" className="num">{amount(imageAmount(row, row.delivered))}</td>
    <td data-label="ერთ გამოყენებულზე" className="num">{row.untracked ? "—" : amount(imageAmount(row, row.used))}</td>
  </>
}

function Columns({ label }: { label: string }) {
  return <thead><tr><th scope="col">{label}</th>
    {["ცდა", "მიწოდებული", "პოსტში", "ხარჯი", "ერთ მიწოდებულზე", "ერთ გამოყენებულზე"].map(k => <th key={k} scope="col" className="num">{k}</th>)}
  </tr></thead>
}

export function ImageCosts({ images, people, month, pilot }: {
  images: ImageSummary; people: MonthCosts["people"]; month: string; pilot: boolean
}) {
  const { all, test, formats, byOwner, perOwner } = images
  const known = imageAmount(all)
  const unit = generationPerCredit(all)
  return <section id="images" className="adm-block">
    <h2>ვიზუალები · {pilot ? "სატესტო და უფასო წვდომა, 24 დეკ. 2026 – 14 იან. 2027" : month}</h2>
    <p><Link href={`/admin/costs?month=${month}${pilot ? "" : "&images=pilot"}#images`}>
      {pilot ? "ყველა ანგარიშის თვის ხარჯი" : "პილოტის ხარჯი · 24 დეკემბერი – 14 იანვარი"} →</Link></p>
    {!all.calls ? <p className="adm-quiet">ამ პერიოდში დასრულებული გენერაცია ჯერ არ აღრიცხულა.</p> : <>
      <dl className="adm-figures">
        <div><dt>გამოსახულებების ხარჯი</dt><dd>{amount(known)}</dd><small>{known?.gel != null && amount({ ...known, gel: null }) + " · "}{all.calls} ცდა</small></div>
        <div><dt>ერთ მიწოდებულზე</dt><dd>{amount(imageAmount(all, all.delivered))}</dd><small>მიწოდებულია {all.delivered} · დაიხარჯა {all.credits} კრედიტი</small></div>
        <div><dt>ერთ გამოყენებულზე</dt><dd>{all.untracked ? "—" : amount(imageAmount(all, all.used))}</dd><small>პოსტს მიემაგრა {all.used} უნიკალური გამოსახულება</small></div>
        <div><dt>ერთ აქტიურ ანგარიშზე</dt><dd>{amount(perOwner)}</dd><small>გენერაცია სცადა {byOwner.filter(o => o.summary.key).length} ანგარიშმა</small></div>
      </dl>
      {unit !== null ? <CreditCost key={month + String(pilot)} unit={unit} debits={all.credits} confirmed={all.confirmed} calls={all.calls}/> :
        <p className="adm-quiet">ერთ კრედიტზე ხარჯის დასათვლელად საჭიროა ყველა ცდის ხარჯი ლარში და თითო მიწოდებულ გამოსახულებაზე ერთი ჩამოჭრილი კრედიტი.</p>}
      <p className="adm-test">სატესტო და უფასო წვდომით OpenAI-ის ხარჯი · {amount(imageAmount(test))} ({test.calls} ცდა). სატესტო გადახდების შემოსავალი · 0 ₾.</p>
      {all.unknown > 0 && <p className="adm-quiet">{all.unknown} ცდის ღირებულება უცნობია. ≥ აღნიშნავს ცნობილ მინიმუმს. არასრული მონაცემებით საშუალო არ ითვლება.</p>}
      {all.untracked > 0 && <p className="adm-quiet">{all.untracked} ძველი გამოსახულების პოსტში გამოყენების ისტორია უცნობია.</p>}
      <table className="adm-table">
        <Columns label="ანგარიში / ბრენდი" />
        {byOwner.map(({ summary, brands }) => {
          const person = people.get(summary.key)
          return <tbody key={summary.key}>
            <tr><th scope="row">{person ? <Link href={"/admin/people/" + encodeURIComponent(summary.key)}>{person.name || person.email}</Link> : "ანგარიში მიუწვდომელია"}
              {brands.length === 1 && <small>{brands[0]!.label}</small>}</th><Cells row={summary} /></tr>
            {brands.length > 1 && brands.map(b => <tr key={b.key}><th scope="row"><small>↳ {b.label}</small></th><Cells row={b} /></tr>)}
          </tbody>
        })}
      </table>
      <details className="adm-offer-create">
        <summary>მოდელი, ხარისხი და ფორმატი · ერთი ცდა საშუალოდ {amount(imageAmount(all, all.calls))}</summary>
        <table className="adm-table"><Columns label="მოდელი / ხარისხი / ზომა" /><tbody>{formats.map(r =>
          <tr key={r.key}><th scope="row">{r.label}</th><Cells row={r} /></tr>
        )}</tbody></table>
      </details>
      <p className="adm-foot">OpenAI-ის ხარჯს რეალური მოთხოვნების ტოკენებით ვაფასებთ. პროვაიდერის მიერ დადასტურებული თანხა გვაქვს {all.confirmed} ცდაზე.
        {" "}ლარში ვიყენებთ გენერაციისას შენახულ კურსს. კურსის გარეშე თანხა დოლარში ჩანს.
        {" "}ვითვლით ყველა ცნობილი ცდის ხარჯს, წარუმატებელი ცდების ჩათვლით. პოსტში ერთსა და იმავე გამოსახულებას ერთხელ ვითვლით, შექმნის თვის მიხედვით.</p>
    </>}
  </section>
}
