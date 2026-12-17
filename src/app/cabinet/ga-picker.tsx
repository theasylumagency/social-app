import type {Access} from "../../lib/brand/ga-link"

type Props={
  brand:{id:string;name:string}
  host:string
  pending:NonNullable<Access["pending"]>
  linked:boolean
}

export function GAPicker({brand,host,pending:{version,choices,more},linked}:Props){
  // The server resolves a submitted index against this version's original array.
  const rows=choices.map((stream,index)=>({stream,index}))
  type Row=typeof rows[number]
  const matches=({stream:s}:Row)=>s.tagMatch==="exact"||s.tagMatch==="multiple"
  const matching=rows.filter(matches)
  const others=rows.filter(row=>!matches(row))
  const exact=matching.length===1&&matching[0]?.stream.tagMatch==="exact"
  const title=!rows.length?"ამ დომენისთვის ვებნაკადი ვერ ვიპოვეთ":
    exact&&!more?"გირჩევთ ამ ვებნაკადს":"რომელი ვებნაკადი დავაკავშიროთ?"

  function guide(){
    if(!rows.length)return more
      ? "ძებნა ჯერ არ დასრულებულა. განაგრძე ძებნა ამავე Google ანგარიშში."
      : "გადაამოწმე, გაქვს თუ არა ამ საიტზე წვდომა არჩეული Google ანგარიშით და სწორად წერია თუ არა დომენი Google Analytics-ში."
    if(exact)return "საიტის მთავარ გვერდზე ნაპოვნი Google-ის ტეგის კოდი ამ ნაკადის კოდს ემთხვევა."
    if(matching.length>1)return "საიტის ტეგებს რამდენიმე ნაკადი შეესაბამება. აირჩიე ის, რომელშიც ვიზიტებს აკვირდები."
    if(matching.length===1)return "მთავარ გვერდზე რამდენიმე ტეგი ვიპოვეთ. შეამოწმე, ამ ნაკადში აღირიცხება თუ არა შენთვის საჭირო ვიზიტები."
    if(others.every(({stream:s})=>s.tagMatch==="different"))
      return "მთავარ გვერდზე ნაპოვნი კოდი ამ სიაში არ ჩანს. გადაამოწმე, რომელი Google ანგარიშით ნახულობ საიტის სტატისტიკას."
    return "საიტის ტეგი ავტომატურად ვერ გადავამოწმეთ. თუ კოდი არ იცი, ჰკითხე საიტის მმართველს, რომელი ნაკადით აღრიცხავთ ვიზიტებს."
  }

  function card(row:Row){
    const {stream:s,index}=row
    const match=matches(row)
    return <button type="submit" name="choice" key={s.property+"/"+s.stream} value={index}
      className="web-match" data-match={match}>
      <span className="ga-choice-info">
        {match&&<strong>{exact&&!more?"კოდი ემთხვევა":"კოდი ნაპოვნია საიტზე"}</strong>}
        <bdi>{s.name}</bdi>
        {s.measurementId&&<span className="ga-measurement" dir="ltr">{s.measurementId}</span>}
        <small><bdi>{host}</bdi> · GA4 {s.property} · ნაკადი {s.stream}</small>
      </span>
      <b>{linked?"შეცვლა":"დაკავშირება"} <span aria-hidden="true">→</span></b>
    </button>
  }

  return <form className="web-start web-picker" method="post" action="/cabinet/brand" aria-label={title}>
    <input type="hidden" name="id" value={brand.id}/>
    <input type="hidden" name="action" value="ga.choose"/>
    <input type="hidden" name="version" value={version}/>
    <h3>{title}</h3>
    <p>{guide()}</p>
    {rows.length>0&&<small>{linked?"არჩეული ნაკადი შეცვლის არსებულ კავშირს ბრენდისთვის":"არჩეული ნაკადიდან ვაჩვენებთ სტატისტიკას ბრენდისთვის"} „<bdi>{brand.name}</bdi>“.</small>}
    {matching.map(card)}
    {matching.length>0&&others.length>0
      ? <details><summary>სხვა ნაკადების ნახვა ({others.length})</summary>{others.map(card)}</details>
      : others.map(card)}
    {more&&rows.length>0&&<small>ამ Google ანგარიშში კიდევ არის შესამოწმებელი საიტები. ძებნის გაგრძელებისას ეს სია შენარჩუნდება.</small>}
    <div className="cab-actions">
      {more&&<button type="submit" name="choice" value="more" className="cab-tool">ძებნის გაგრძელება</button>}
      <button type="submit" name="choice" value="cancel" className="cab-tool">გაუქმება</button>
    </div>
  </form>
}
