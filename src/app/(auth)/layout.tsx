import type { Metadata } from "next"
import Link from "next/link"

export const metadata: Metadata = { title: "შესვლა — UNDA", referrer: "same-origin", robots: { index: false, follow: false } }

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="auth-shell">
      <aside className="auth-story">
        <Link href="https://unda.pro/" className="brand-mark"><span className="brand-symbol" aria-hidden="true">U</span><span>UNDA</span></Link>
        <div className="auth-story-copy">
          <span className="eyebrow">UNDA Social</span>
          <h1>შენი სოციალური<br />მედიის AI გუნდი.</h1>
          <p>გაეცანი სამუშაო სივრცეს, შეისწავლე ბიზნესები და შეინახე კვლევები. ტარიფს მაშინ აირჩევ, როცა დაგჭირდება.</p>
          <div className="auth-trial-note"><span aria-hidden="true">U</span><div><strong>ერთი სივრცე თქვენი ბრენდებისთვის</strong><p>შენი კვლევები კაბინეტში დაგხვდება.<br />პირადი ანგარიში უფასოა.</p></div></div>
        </div>
        <p className="auth-story-footer">UNDA · unda.pro</p>
      </aside>
      <section className="auth-content" aria-label="ანგარიშზე წვდომა">{children}</section>
    </main>
  )
}
