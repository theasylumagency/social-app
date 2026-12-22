import Link from "next/link"

export function VerificationStatus({ confirmed, next }: { confirmed: boolean; next: string }) {
  return (
    <div className="auth-card">
      <span className="eyebrow">UNDA ანგარიში</span>
      <div role={confirmed ? "status" : "alert"}>
        <h2>{confirmed ? "ანგარიში წარმატებით დადასტურდა" : "ელფოსტა ვერ დადასტურდა"}</h2>
        <p className="auth-intro">{confirmed
          ? "ელფოსტა დადასტურებულია. გასაგრძელებლად შედი ანგარიშში შენი ელფოსტითა და პაროლით."
          : "ბმული არასწორია ან ვადა გაუვიდა. სცადე ელფოსტითა და პაროლით შესვლა. თუ ელფოსტა ჯერ არ დაგიდასტურებია, ახალ ბმულს გამოგიგზავნით."}</p>
      </div>
      <Link className="auth-primary auth-button-link" replace href={"/login?next=" + encodeURIComponent(next)}>შესვლა</Link>
    </div>
  )
}
