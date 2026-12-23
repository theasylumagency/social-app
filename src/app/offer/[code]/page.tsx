import type { Metadata } from "next"
import { cookies } from "next/headers"
import { notFound } from "next/navigation"
import { currentSession } from "../../_server/auth"
import { getDatabasePool } from "../../_server/database"
import { CabinetShell } from "../../cabinet/theme"
import { Policies } from "../../policy-links"
import { getOffer, type OfferView } from "../../../lib/billing/offers"
import { ChangeAccount, RefreshStatus } from "./controls"
import { entry, validId } from "./paths"
import { OfferDetails } from "./view"
import "../../cabinet/palette.css"
import "./offer.css"

export const metadata: Metadata = {
  title: "პერსონალური შეთავაზება · UNDA Social",
  robots: { index: false, follow: false, nocache: true },
  // Keep the invitation path out of Referer while retaining Origin on same-site POST.
  referrer: "strict-origin",
}

type Props = { params: Promise<{ code: string }>; searchParams: Promise<{ issue?: string | string[] }> }

export default async function OfferPage({ params, searchParams }: Props) {
  const { code } = await params
  if (!validId(code)) notFound()
  const [session, jar, query] = await Promise.all([currentSession(), cookies(), searchParams])
  const user = session?.user.emailVerified ? session.user : null
  const theme = jar.get("unda-theme")?.value
  const path = "/offer/" + code
  // An anonymous visit (including an email link preview) cannot claim a seat
  // or reveal whether a code is valid, which service it grants, or its price.
  let offer: OfferView | null = null
  let unavailable = false
  if (user) {
    try { offer = await getOffer(getDatabasePool(), code, user.id) }
    catch { unavailable = true }
  }

  return <CabinetShell initial={theme === "light" || theme === "dark" ? theme : "auto"} header={null}>
    <main className="cab-main unda-offer">
      <div className="cab-panel" data-clarity-mask="true">
        {!user ? <>
          <span className="cab-tag">UNDA Social</span>
          <h1>შენი პერსონალური შეთავაზება</h1>
          <p>პირობების სანახავად შედი შენს ანგარიშში. თუ მოწვევა ელფოსტით მიიღე, იგივე მისამართი გამოიყენე.</p>
          <div className="cab-actions">
            <a href={entry(path)} className="cab-button" rel="noreferrer">შესვლა</a>
            <a href={entry(path, true)} rel="noreferrer">ანგარიშის შექმნა</a>
          </div>
        </> : unavailable ? <>
          <h1>შეთავაზება ვერ ჩაიტვირთა</h1>
          <p role="alert">დაკავშირება დროებით ვერ მოხერხდა. სცადე ხელახლა.</p>
          <a className="cab-button" href={path}>გვერდის განახლება</a>
        </> : !offer ? <>
          <h1>შეთავაზება მიუწვდომელია</h1>
          <p>გადაამოწმე ბმული და ანგარიშის ელფოსტა. თუ ორივე სწორია, დაუკავშირდი მას, ვინც ეს ბმული გამოგიგზავნა.</p>
          <a href="/cabinet">პირად კაბინეტში დაბრუნება</a>
        </> : <OfferDetails offer={offer} path={path} actor={user.id} issue={query.issue}/>}
        {offer?.status === "claimed" && <RefreshStatus pending="approval"/>}
        {offer?.status === "processing" && <RefreshStatus pending="payment"/>}
        {user && <div className="offer-account">
          <bdi>{user.email}</bdi>
          <ChangeAccount login={entry(path)} />
        </div>}
      </div>
      <Policies />
    </main>
  </CabinetShell>
}
