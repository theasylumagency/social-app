"use client"

import Link from "next/link"
import { Policies } from "../policy-links"
import { useRouter } from "next/navigation"
import { useEffect, useRef, useState, type FormEvent } from "react"
import { measure } from "../measurement"
import { authClient } from "../../lib/auth/client"
import { checkoutFields, verificationReturn } from "../../lib/auth/entry"
import { authErrorMessage, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "../../lib/auth/policy"

type Mode = "login" | "register" | "forgot" | "reset"
type Props = {
  mode: Mode
  closedBeta?: boolean
  inviteUntil?: number | null
  next?: string
  newUserNext?: string
  google?: boolean
  github?: boolean
  token?: string
  initialError?: string
}

const copy: Record<Mode, { title: string; intro: string; action: string }> = {
  login: { title: "კეთილი დაბრუნება", intro: "შედი პირად კაბინეტში. კვლევების სანახავად გამოწერა არ გჭირდება.", action: "შესვლა" },
  register: { title: "დაიწყე UNDA-სთან ერთად", intro: "შექმენი ანგარიში. რეგისტრაციისთვის ბარათი არ გჭირდება.", action: "ანგარიშის შექმნა" },
  forgot: { title: "პაროლის აღდგენა", intro: "მოგწერთ ბმულს, რომლითაც ახალ პაროლს დააყენებ.", action: "ბმულის გამოგზავნა" },
  reset: { title: "დააყენე ახალი პაროლი", intro: "ეს პაროლი იმავე UNDA ანგარიშში შესასვლელად გამოგადგება.", action: "პაროლის შენახვა" },
}

function formError(code: string | undefined, closedBeta: boolean) {
  if (closedBeta && code && ["INVALID_EMAIL_OR_PASSWORD", "signup_disabled", "BETA_CLOSED", "OAUTH_LINK_ERROR", "unable_to_create_session"].includes(code)) {
    return "შესვლა ვერ მოხერხდა. გადაამოწმე მონაცემები და გამოიყენე მოწვევასთან დაკავშირებული ანგარიში."
  }
  return authErrorMessage(code)
}

export function AuthForm({ mode, closedBeta = false, inviteUntil = null, next = "/", newUserNext = next, google = false, github = false, token, initialError }: Props) {
  const destination = new URL(next, "https://app.unda.pro")
  const picked = ["/cabinet","/sandbox","/sandbox/start"].includes(destination.pathname) ? checkoutFields(destination.searchParams) : null
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(initialError ? formError(initialError, closedBeta) : "")
  const [success, setSuccess] = useState("")
  const [rememberMe, setRememberMe] = useState(false)
  const [visible, setVisible] = useState(false)
  const [email, setEmail] = useState("")
  const [needsVerification, setNeedsVerification] = useState(false)
  const [expired, setExpired] = useState<number | null>(null)
  useEffect(() => {
    if (inviteUntil === null) return
    const timer = setTimeout(() => setExpired(inviteUntil), Math.max(0, inviteUntil * 1000 - Date.now()))
    return () => clearTimeout(timer)
  }, [inviteUntil])
  const invited = mode === "login" && closedBeta && google && inviteUntil !== null && expired !== inviteUntil
  const isEntry = mode === "login" || mode === "register"
  const hasPassword = isEntry || mode === "reset"
  const invalidReset = mode === "reset" && (!token || Boolean(initialError))
  const details = copy[mode]
  const verificationCallback = verificationReturn(newUserNext)
  const research = isEntry && destination.pathname === "/research"
  const started = useRef(false)
  function registrationStarted() {
    if (mode === "register" && !started.current) started.current = measure({ name: "registration_start" })
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    registrationStarted()
    const values = new FormData(event.currentTarget)
    const password = String(values.get("password") || "")
    if (mode === "reset" && password !== values.get("confirmPassword")) {
      setError("პაროლები ერთმანეთს არ ემთხვევა.")
      return
    }
    setBusy(true)
    setError("")
    setSuccess("")
    try {
      if (mode === "login") {
        // Only a public research or checkout choice belongs in an automatic
        // verification resend. Keep private cabinet destinations in this tab.
        const publicChoice = research || (picked && destination.pathname === "/sandbox" && !destination.searchParams.has("result")) || next === "/cabinet?tab=subscription"
        const result = await authClient.signIn.email({ email: email.trim(), password, rememberMe,
          ...(publicChoice ? { callbackURL: next } : {}),
        })
        if (result.error) {
          setNeedsVerification(!closedBeta && result.error.code === "EMAIL_NOT_VERIFIED")
          setError(formError(result.error.status === 429 ? "TOO_MANY_REQUESTS" : result.error.code, closedBeta))
        } else if (!result.data?.redirect) { router.replace(next); router.refresh() }
      } else if (mode === "register") {
        const result = await authClient.signUp.email({ name: String(values.get("name") || "").trim(), email: email.trim(), password, callbackURL: verificationCallback })
        if (result.error) setError(authErrorMessage(result.error.status === 429 ? "TOO_MANY_REQUESTS" : result.error.code))
        else {
          setSuccess("შეამოწმე ელფოსტა. ანგარიშის გასააქტიურებლად გახსენი დადასტურების ბმული, შემდეგ შედი ანგარიშში.")
          setNeedsVerification(true)
        }
      } else if (mode === "forgot") {
        const result = await authClient.requestPasswordReset({ email: email.trim(), redirectTo: `/reset-password?next=${encodeURIComponent(next)}` })
        if (result.error) setError(authErrorMessage(result.error.status === 429 ? "TOO_MANY_REQUESTS" : result.error.code))
        else setSuccess("თუ ამ ელფოსტაზე ანგარიში არსებობს, პაროლის დაყენების ბმულს მიიღებ. შეამოწმე სპამის საქაღალდეც.")
      } else if (token) {
        const result = await authClient.resetPassword({ newPassword: password, token })
        if (result.error) setError(authErrorMessage(result.error.code))
        else setSuccess("პაროლი შენახულია. უსაფრთხოებისთვის წინა სესიები დასრულდა. შედი ახალი პაროლით ან Google-ით.")
      }
    } catch {
      setError("სერვერთან დაკავშირება ვერ მოხერხდა. სცადე ხელახლა.")
    } finally { setBusy(false) }
  }

  async function social(provider: "google" | "github", enroll = false) {
    registrationStarted()
    setBusy(true)
    setError("")
    try {
      const result = await authClient.signIn.social({ provider, callbackURL: next, newUserCallbackURL: newUserNext,
        errorCallbackURL: `/login?next=${encodeURIComponent(next)}`, additionalData: { rememberMe, ...(enroll ? { betaRegistration: true } : {}) },
        ...(enroll ? { requestSignUp: true } : {}) })
      if (result.error) { setError(formError(result.error.code, closedBeta)); setBusy(false) }
    } catch { setError("შესვლა ვერ დაიწყო. სცადე ხელახლა."); setBusy(false) }
  }

  async function resend() {
    setBusy(true)
    setError("")
    try {
      const result = await authClient.sendVerificationEmail({ email: email.trim(), callbackURL: verificationCallback })
      if (result.error) setError(authErrorMessage(result.error.status === 429 ? "TOO_MANY_REQUESTS" : result.error.code))
      else setSuccess("თუ ელფოსტას დადასტურება სჭირდება, ახალ ბმულს მიიღებ. შეამოწმე მიღებული წერილები.")
    } catch { setError("წერილის მოთხოვნა ვერ დასრულდა. სცადე ხელახლა.") }
    finally { setBusy(false) }
  }

  return (
    <div className="auth-card">
      <span className="eyebrow">UNDA ანგარიში</span>
      <h2>{details.title}</h2>
      <p className="auth-intro">{closedBeta && mode === "login"
        ? invited ? "თუ მოწვევა მიიღე, დარეგისტრირდი იმ Google ანგარიშით, რომელიც მოწვევაშია მითითებული." :
          "შესვლა მხოლოდ მოწვეულ მომხმარებლებს შეუძლიათ. რეგისტრაცია 15 იანვარს გაიხსნება."
        : research || (mode==="register"&&newUserNext==="/research")
        ? "შესვლის შემდეგ ბრენდის უფასო კვლევას გააგრძელებ. ნახავ, როგორ აფასებს გუნდი შენს შეთავაზებას და რა შეიძლება იყოს მნიშვნელოვანი მყიდველისთვის. ბარათი არ გჭირდება."
        : picked && isEntry ? "შესვლის შემდეგ გადაამოწმებ არჩეულ ტარიფს და გადახდის პირობებს." : details.intro}</p>
      {picked && isEntry ? <p className="auth-selection">UNDA Social · {picked.name}{picked.extra>0?" · "+picked.brands+" ბრენდი":""} · სტანდარტული ფასი {picked.standardPrice} ₾ {picked.period==="year" ? "წელიწადში" : "თვეში"}</p> : null}
      {research && destination.searchParams.get("website") && <p className="auth-selection">{destination.searchParams.get("website")}</p>}
      {error ? <p className="auth-message error" role="alert">{error}</p> : null}
      {success ? <p className="auth-message success" role="status">{success}</p> : null}

      {isEntry && !success ? <>
        {invited && <div className="auth-providers">
          <button type="button" className="auth-provider" disabled={busy} onClick={() => social("google", true)}>
            Google-ით რეგისტრაცია
          </button>
          <small>მხოლოდ მოწვევით · თბილისის დროით {new Date(inviteUntil * 1000).toLocaleTimeString("en-GB", {
            timeZone: "Asia/Tbilisi", hour: "2-digit", minute: "2-digit",
          })}-მდე</small>
        </div>}
        {google || github ? <div className="auth-providers">
          {google ? <button className="auth-provider" type="button" disabled={busy} onClick={() => social("google")}><span className="google-letter" aria-hidden="true">G</span>{invited ? "Google-ით შესვლა" : "Google-ით გაგრძელება"}</button> : null}
          {github ? <button className="auth-provider" type="button" disabled={busy} onClick={() => social("github")}>GitHub-ით გაგრძელება</button> : null}
        </div> : null}
        {mode === "login" || google || github ? <label className="auth-remember"><input type="checkbox" checked={rememberMe} onChange={(event) => setRememberMe(event.target.checked)} disabled={busy} /><span>დამიმახსოვრე ამ მოწყობილობაზე<small>30 დღე · მხოლოდ პირად მოწყობილობაზე</small></span></label> : null}
        {google || github ? <div className="auth-divider"><span>ან ელფოსტით</span></div> : null}
      </> : null}

      {!success && !invalidReset ? <form className="auth-form" onSubmit={submit} onInput={registrationStarted} aria-busy={busy}>
        {mode === "register" ? <label htmlFor="name">შენი სახელი<input id="name" name="name" autoComplete="name" required minLength={2} maxLength={80} disabled={busy} /></label> : null}
        {mode !== "reset" ? <label htmlFor="email">ელფოსტა<input id="email" name="email" type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} required maxLength={254} disabled={busy} /></label> : null}
        {hasPassword ? <label htmlFor="password">პაროლი<div className="auth-password"><input id="password" name="password" type={visible ? "text" : "password"} autoComplete={mode === "login" ? "current-password" : "new-password"} required minLength={mode === "login" ? 1 : PASSWORD_MIN_LENGTH} maxLength={PASSWORD_MAX_LENGTH} disabled={busy} aria-describedby={mode !== "login" ? "password-hint" : undefined} /><button type="button" onClick={() => setVisible(!visible)} aria-label={visible ? "პაროლის დამალვა" : "პაროლის ჩვენება"} aria-pressed={visible}>{visible ? "დამალვა" : "ჩვენება"}</button></div>{mode !== "login" ? <small id="password-hint">სულ მცირე {PASSWORD_MIN_LENGTH} სიმბოლო. შეგიძლია გამოიყენო გრძელი ფრაზა.</small> : null}</label> : null}
        {mode === "reset" ? <label htmlFor="confirmPassword">გაიმეორე პაროლი<input id="confirmPassword" name="confirmPassword" type={visible ? "text" : "password"} autoComplete="new-password" required maxLength={PASSWORD_MAX_LENGTH} disabled={busy} /></label> : null}
        {mode === "login" ? <Link className="auth-forgot" href={`/forgot-password?next=${encodeURIComponent(next)}`}>პაროლი დაგავიწყდა?</Link> : null}
        <button className="auth-primary" type="submit" disabled={busy}>{busy ? "მიმდინარეობს…" : details.action}</button>
      </form> : null}
      {needsVerification && email ? <button className="auth-text-button" type="button" onClick={resend} disabled={busy}>დადასტურების წერილის ხელახლა გამოგზავნა</button> : null}
      {invalidReset ? <Link className="auth-primary auth-button-link" href={`/forgot-password?next=${encodeURIComponent(next)}`}>ახალი ბმულის მოთხოვნა</Link> : null}
      <Policies/>
      <p className="auth-switch">{mode === "login" && closedBeta
        ? <a lang="en" href="/beta/login">Meta reviewer sign in</a>
        : mode === "login" ? <>ჯერ არ გაქვს ანგარიში? <Link href={`/register?next=${encodeURIComponent(next)}`}>რეგისტრაცია</Link></> : <>უკვე გაქვს ანგარიში? <Link href={`/login?next=${encodeURIComponent(mode === "register" && success ? newUserNext : next)}`}>შესვლა</Link></>}</p>
    </div>
  )
}
