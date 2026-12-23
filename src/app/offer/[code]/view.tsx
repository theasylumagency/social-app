import { SUBSCRIPTION_PLANS } from "../../../application/subscriptions/policy"
import type { OfferView } from "../../../lib/billing/offers"
import { Action } from "./controls"

const dateTime = new Intl.DateTimeFormat("ka-GE", {
  day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  hourCycle: "h23", timeZone: "Asia/Tbilisi",
})

function When({ date }: { date: Date }) {
  return <time dateTime={date.toISOString()}>{dateTime.format(date)}</time>
}

const titles: Record<OfferView["status"], string> = {
  open: "შენი შეთავაზება",
  claimed: "მოთხოვნა გაგზავნილია",
  approved: "შეთავაზება დადასტურდა",
  processing: "ველოდებით ბანკის დასტურს",
  active: "პაკეტი აქტიურია",
  rejected: "მოთხოვნა არ დადასტურდა",
  revoked: "შეთავაზება გაუქმებულია",
  expired: "შეთავაზების ვადა გავიდა",
  refund_pending: "თანხის დაბრუნება მიმდინარეობს",
  refunded: "თანხა დაბრუნებულია",
  review: "გადახდას ვამოწმებთ",
  ended: "პაკეტის ვადა დასრულდა",
}

type Props = { offer: OfferView; actor: string; path: string; issue: string | string[] | undefined }

export function OfferDetails({ offer, actor, path, issue }: Props) {
  const { amount, status, ready, paymentId, startsAt, endsAt, duration, unit } = offer
  const plan = SUBSCRIPTION_PLANS[offer.plan as keyof typeof SUBSCRIPTION_PLANS]
  const price = (amount / 100).toLocaleString("ka-GE", { minimumFractionDigits: amount % 100 ? 2 : 0 }) + " ₾"
  const available = status === "open" || status === "claimed" || status === "approved"
  const check = paymentId ? "/payment/bog/" + paymentId : path
  const paying = status === "approved" || status === "processing"
  const free = amount === 0
  return <>
    <div>
      <span className="offer-tag">UNDA Social · პერსონალური შეთავაზება</span>
      <h1 aria-live="polite">{titles[status]}</h1>
    </div>

    <dl className="offer-terms">
      <div><dt>პაკეტი</dt><dd>{plan.name} · {plan.brandLimit === 1 ? "1 ბრენდი" : plan.brandLimit + " ბრენდამდე"}</dd></div>
      <div><dt>მომსახურების ვადა</dt><dd>{duration} {unit === "months" ? "თვე" : "დღე"}</dd></div>
      {startsAt && <div><dt>დაწყება</dt><dd><When date={startsAt}/></dd></div>}
      {endsAt && <div><dt>დასრულება</dt><dd><When date={endsAt}/></dd></div>}
      <div><dt>{status === "active" && !free ? "გადახდილია" : "მთლიანი ღირებულება"}</dt>
        <dd>{free ? "უფასო" : price}</dd></div>
    </dl>

    {available && <p className="cab-help">შეთავაზების ბოლო ვადა · <When date={offer.expiresAt}/> (თბილისის დროით)</p>}
    {startsAt && endsAt && <p className="cab-help">მომსახურების პერიოდი მითითებულია თბილისის დროით.</p>}
    {issue === "account" && <p className="cab-alert" role="alert">ანგარიში შეიცვალა. გაგრძელებამდე გადაამოწმე ელფოსტა.</p>}
    {status === "open" && <>
      {issue === "claim" && <p className="cab-alert" role="alert">მოთხოვნა ვერ გაიგზავნა. სცადე ხელახლა.</p>}
      <p>შეთავაზებას ამ ანგარიშზე მიიღებ. {free
        ? "როგორც კი UNDA-ს გუნდი მოთხოვნას დაადასტურებს, პაკეტი უფასოდ გააქტიურდება."
        : "როგორც კი UNDA-ს გუნდი მოთხოვნას დაადასტურებს, გადახდას ამავე გვერდზე შეძლებ."}</p>
      <Action path={path} actor={actor} action="claim" label="დადასტურების მოთხოვნა" />
    </>}
    {status === "claimed" && <>
      <p role="status">UNDA-ს გუნდი შენს მოთხოვნას განიხილავს. დადასტურებისას ელფოსტით შეგატყობინებთ. ამავე ბმულითაც შეგიძლია დაბრუნდე.</p>
      <a href={path} className="cab-button">სტატუსის შემოწმება</a>
    </>}
    {paying && <>
      {status === "approved" && issue === "retry" &&
        <p className="cab-alert" role="status">გადახდა არ დასრულებულა. შეგიძლია ხელახლა სცადო.</p>}
      {issue === "payment" && <p className="cab-alert" role="alert">გადახდაზე გადასვლა ვერ მოხერხდა. გადაამოწმე სტატუსი.</p>}
      {status === "processing" &&
        <p role="status">თუ თანხა უკვე ჩამოგეჭრა, დაელოდე დადასტურებას. პაკეტი ავტომატურად გააქტიურდება.</p>}
      {ready && !free ? <>
        <p>ერთჯერად გადახდას საქართველოს ბანკის გვერდზე შეასრულებ. ვადა გადახდის დადასტურებისთანავე დაიწყება. პაკეტი ავტომატურად არ განახლდება.</p>
        <div className="cab-actions">
          <Action path={path} actor={actor} action="pay" label={
            status === "processing" ? "გადახდის გაგრძელება" : "გადაიხადე " + price
          } />
          {status === "processing" && <a href={check}>სტატუსის შემოწმება</a>}
        </div>
      </> : <>
        {status === "approved" && <p role="status">{free
          ? "პაკეტის გააქტიურებას ველოდებით."
          : "გადახდა დროებით მიუწვდომელია. სცადე მოგვიანებით."}</p>}
        <a className="cab-button" href={check}>სტატუსის შემოწმება</a>
      </>}
    </>}
    {status === "active" && <>
      <p role="status">{free ? "პაკეტი უფასოდ გააქტიურდა." : "გადახდა დადასტურებულია."} ვადის გასვლისას პაკეტი ავტომატურად არ განახლდება.</p>
      <a className="cab-button" href="/cabinet">სამუშაო სივრცეში შესვლა</a>
    </>}
    {status === "review" && <>
      <p role="status">დამატებითი შემოწმება გვჭირდება. თანხა ხელახლა არ გადაიხადო.</p>
      <a className="cab-button" href={check}>სტატუსის შემოწმება</a>
    </>}
    {status === "refund_pending" && <>
      <p role="status">ველოდებით ბანკისგან თანხის დაბრუნების დადასტურებას.</p>
      <a className="cab-button" href={check}>სტატუსის შემოწმება</a>
    </>}
    {(status === "rejected" || status === "revoked" || status === "expired") &&
      <p>ახალი შეთავაზებისთვის დაუკავშირდი მას, ვინც ეს ბმული გამოგიგზავნა.</p>}
    {status !== "active" && <a className="offer-home" href="/cabinet">პირადი კაბინეტი</a>}
  </>
}
