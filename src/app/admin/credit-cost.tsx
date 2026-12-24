"use client"

import { useState } from "react"
import { recoveryTetri } from "../../application/admin-console/credit-cost"

const number = (s: string) => /^\d{1,6}([.,]\d{1,6})?$/.test(s) ? Number(s.replace(",", ".")) : NaN

export function CreditCost({ unit, debits, confirmed, calls }: {
  unit: number; debits: number; confirmed: number; calls: number
}) {
  const [size, setSize] = useState("20")
  const [percent, setPercent] = useState("0")
  const [fixed, setFixed] = useState("0")
  const [extra, setExtra] = useState("0")
  const quantity = /^\d{1,6}$/.test(size) ? Number(size) : NaN
  const total = recoveryTetri(unit, quantity, number(fixed), number(percent), number(extra))
  return <details className="adm-offer-create" data-clarity-mask="true">
    <summary>ერთი კრედიტის {confirmed === calls ? "ხარჯი" : "სავარაუდო ხარჯი"} · {(unit * 100).toFixed(2)} თეთრი</summary>
    <p className="adm-quiet">ყველა ცდის ხარჯი გავყავით დახარჯული კრედიტების რაოდენობაზე ({debits}).
      {" "}OpenAI-ის მიერ დადასტურებულია {confirmed} ცდა {calls}-დან.
      {confirmed !== calls && " დანარჩენი ცდების ხარჯი ტოკენებითაა შეფასებული."}</p>
    <fieldset className="adm-offer-fields">
      <legend>პაკეტის ფასი მოგების გარეშე</legend>
      <label>კრედიტების რაოდენობა<input inputMode="numeric" maxLength={6} value={size} onChange={e=>setSize(e.target.value)}/></label>
      <label>გადახდის საკომისიო (%)<input inputMode="decimal" maxLength={9} value={percent} onChange={e=>setPercent(e.target.value)}/></label>
      <label>ფიქსირებული საკომისიო პაკეტზე (₾)<input inputMode="decimal" maxLength={9} value={fixed} onChange={e=>setFixed(e.target.value)}/></label>
      <label>სხვა პირდაპირი ხარჯი კრედიტზე (₾)<input inputMode="decimal" maxLength={10} value={extra} onChange={e=>setExtra(e.target.value)}/></label>
    </fieldset>
    <p className="adm-test" role="status">{total === null ? "შეიყვანე 1–100 000 კრედიტი, არაუარყოფითი ხარჯები და 100%-ზე ნაკლები საკომისიო." :
      <><strong>{quantity} კრედიტი · {(total / 100).toFixed(2)} ₾</strong> · ერთ კრედიტზე {(total / quantity).toFixed(2)} თეთრი</>}</p>
    <p className="adm-foot">მიუთითე ფაქტობრივი საკომისიოები. საწყის გამოთვლაში ისინი ნულის ტოლია.
      {" "}მთელი პაკეტის თანხას თეთრამდე ზემოთ ვამრგვალებთ. ეს გამოთვლა გასაყიდ ფასს არ ცვლის.</p>
  </details>
}
