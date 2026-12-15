import { Icon } from "../workspace/icons"

const analyticsHelp="Google Analytics-ის გამართვაში ყველა ტარიფზე დაგეხმარებით"
const analyticsTest="GA4-ს პირდაპირ ჯერ მხოლოდ Google-ის სატესტო სიაში დამატებული ანგარიშით დააკავშირებ."

// This only describes the price being viewed. Eligibility comes from the
// current membership, never a query string or a future billing choice.
export function SiteBenefit({period,checkoutPlan}:{period:string;checkoutPlan?:string}){
  const annual=period==="year"
  if(checkoutPlan&&(!annual||checkoutPlan!=="solo")){
    return <p className="site-plan-note">
      {analyticsHelp}. {analyticsTest} UNDA მხოლოდ მონაცემების წაკითხვის უფლებას ითხოვს.{" "}
      {checkoutPlan==="solo"?"საინფორმაციო საიტის შექმნა და ჰოსტინგი მხოლოდ წლიურ Single-ში შედის.":"ვებსაიტის შექმნის პირობებსა და ფასს ცალკე შევათანხმებთ."}
    </p>
  }
  return <details className="site-benefit" data-period={period}>
    <summary>
      <Icon name="globe"/>
      <span>
        <strong>{annual?"წლიური Single · საინფორმაციო ვებსაიტი უფასოდ":analyticsHelp}</strong>
        <span>{annual?"ჰოსტინგი წლიური გამოწერის ვადით შედის ფასში. დომენის საფასურს ცალკე იხდი.":
          "საინფორმაციო ვებსაიტის შექმნა და ჰოსტინგი მხოლოდ წლიურ Single-ში შედის."}</span>
        <span>{analyticsTest}</span>
      </span>
      <span>პირობები <Icon name="down"/></span>
    </summary>
    <div>
      <table aria-label="ვებსაიტის მომსახურება გამოწერის პერიოდის მიხედვით">
        <thead><tr><th scope="col">მომსახურება</th><th scope="col">თვიური</th><th scope="col">წლიური</th></tr></thead>
        <tbody>
          <tr><th scope="row">GA4-ის დაკავშირება სატესტო სიაში დამატებული ანგარიშით</th><td>ყველა</td><td>ყველა</td></tr>
          <tr><th scope="row">ანალიტიკის გამართვაში დახმარება</th><td>ყველა</td><td>ყველა</td></tr>
          <tr><th scope="row">საინფორმაციო საიტის შექმნა</th><td>არა</td><td>Single</td></tr>
          <tr><th scope="row">ჩვენ მიერ შექმნილი საიტის ჰოსტინგი</th><td>არა</td><td>Single</td></tr>
        </tbody>
      </table>
      <p>Google Analytics-ის დასაკავშირებლად მხოლოდ მონაცემების წაკითხვის უფლებას ვითხოვთ. არსებულ საიტზე დამატებით ტექნიკურ სამუშაოებს ცალკე შევათანხმებთ.</p>
      <p>Single-ის წლიური საფასურის წინასწარ გადახდისას შენს ბრენდს ერთ საინფორმაციო ვებსაიტს შევუქმნით და ანალიტიკას გავუმართავთ. თუ საიტი უკვე გაქვს, წინასწარი შეთანხმებით ახალი საიტის ნაცვლად კამპანიის გვერდს მოვამზადებთ.</p>
      <p>საიტი შენ გეკუთვნის და შეგიძლია სხვა ჰოსტინგზე გადაიტანო. ჰოსტინგის ხარჯს Single-ის წლიური გამოწერის ვადით ჩვენ ვფარავთ. დომენი შენს სახელზე რეგისტრირდება და მის საფასურს ცალკე იხდი.</p>
      <p>Manager-ის, Agency-სა და ინდივიდუალური ტარიფის შემთხვევაში ვებსაიტის შექმნა ცალკე ფასდება. ონლაინმაღაზიის, ჯავშნების სისტემისა და სხვა ინდივიდუალური ფუნქციების ფასს ყველა ტარიფზე ცალკე შევათანხმებთ.</p>
      <p>სატესტო გადახდა საიტის შექმნას ან გამოქვეყნებას ავტომატურად არ იწყებს.</p>
    </div>
  </details>
}
