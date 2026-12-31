import type { DossierHistoryEntry } from "../../infrastructure/postgres/brand-discovery-store"
import { BrandBrief } from "./brand-brief"
import type { BrandDossier } from "../../blueprints/social/brand-discovery/model"
import Link from "next/link"
import type { ReactNode } from "react"
import { displayDate, knowledgeList, knowledgeText, safeSourceUrl, shiftWeek, weekLabel, type DashboardBrand, type DashboardSource, type WeeklyBrief } from "../../application/dashboard/model"
import { WeeklyPlanningClient } from "./weekly-planning-client"
import type { PlanningView } from "../../blueprints/social/weekly-planning/model"
import { Icon, type IconName } from "./icons"
import { ConnectionsClient } from "./connections-client"
import type { ConnectionAccountView } from "../../application/social-connections/view"

export function PageHeading({ eyebrow, title, description, children }: { eyebrow: string; title: string; description: string; children?: ReactNode }) {
  return <div className="ws-page-heading"><div><p className="ws-eyebrow">{eyebrow}</p><h1>{title}</h1><p>{description}</p></div>{children}</div>
}

function EmptyState({ icon, title, children, compact = false }: { icon: IconName; title: string; children: ReactNode; compact?: boolean }) {
  return <div className={`ws-empty ${compact ? "ws-empty-compact" : ""}`}><span className="ws-empty-icon"><Icon name={icon} /></span><h3>{title}</h3>{children}</div>
}

export function WeekView({ brand, week, today, brief, planning, ownerId }: { brand: DashboardBrand; sources: DashboardSource[]; week: string; today: string; brief: WeeklyBrief; planning: PlanningView; ownerId: string }) {
  return <><PageHeading eyebrow="ბრენდის ხედვიდან — კვირის გადაწყვეტილებამდე" title={week === today ? "თქვენი კვირის გეგმა" : "კვირის სამუშაო სივრცე"} description={`${brand.name} · ამოცანა, მისი საფუძველი და კონტენტის მიმართულებები`}><div className="ws-week-picker"><Link href={`/workspace/week?week=${shiftWeek(week, -1)}`} aria-label="წინა კვირა"><Icon name="chevron" style={{ transform: "rotate(180deg)" }} /></Link><span><Icon name="week" />{weekLabel(week)}</span><Link href={`/workspace/week?week=${shiftWeek(week, 1)}`} aria-label="შემდეგი კვირა"><Icon name="chevron" /></Link></div></PageHeading>{week !== today ? <Link className="ws-back-current" href="/workspace/week">მიმდინარე კვირაზე დაბრუნება <Icon name="arrow" /></Link> : null}<WeeklyPlanningClient key={`${brand.id}:${week}`} initial={planning} initialPriority={brief?.objective ?? ""} brandId={brand.id} week={week} ownerId={ownerId} /></>
}

export function ContentView({ planning, brand, ownerId, week }: { planning: PlanningView; brand: DashboardBrand; ownerId: string; week: string }) {
  return <><PageHeading eyebrow="ტექსტები · გამოსახულებები · განხილვა" title="თქვენი კონტენტი" description={`${brand.name} · კვირის გეგმის მიხედვით მომზადებული პოსტები`}><div className="ws-week-picker"><Link href={`/workspace/content?week=${shiftWeek(week, -1)}`} aria-label="წინა კვირა"><Icon name="chevron" style={{ transform: "rotate(180deg)" }} /></Link><span><Icon name="week" />{weekLabel(week)}</span><Link href={`/workspace/content?week=${shiftWeek(week, 1)}`} aria-label="შემდეგი კვირა"><Icon name="chevron" /></Link></div></PageHeading><WeeklyPlanningClient key={`${brand.id}:${week}:content`} initial={planning} initialPriority="" brandId={brand.id} ownerId={ownerId} week={week} mode="content" /></>
}

export function ResultsView() {
  return <><PageHeading eyebrow="შედეგიდან — შემდეგ გადაწყვეტილებამდე" title="რას ვსწავლობთ" description="რა გავაკეთეთ, რა მოხდა და რას შევცვლით შემდეგ." /><section className="ws-card ws-results-empty"><EmptyState icon="results" title="შედეგები ჯერ არ დაგროვებულა"><p>პირველი პოსტების გამოქვეყნებისა და სოციალური ანგარიშების<br />დაკავშირების შემდეგ აქ გამოჩნდება გაზომილი შედეგები.</p><Link className="ws-button ws-button-green" href="/workspace/connections">კავშირების ნახვა <Icon name="arrow" /></Link></EmptyState></section>
    <div className="ws-learning-grid">{[{ icon: "target", title: "რა მოხდა?", text: "თითოეული პოსტის შედეგი მის მიზანთან ერთად შეფასდება." }, { icon: "brand", title: "რა ვისწავლეთ?", text: "დასკვნებისთვის საკმარისი მონაცემი გვჭირდება. ერთი პოსტი წესს არ ქმნის." }, { icon: "arrow", title: "რას შევცვლით?", text: "დასაბუთებული დასკვნა შემდეგი კვირის გადაწყვეტილებაში აისახება." }].map((item) => <section className="ws-card" key={item.title}><Icon name={item.icon as IconName} /><h2>{item.title}</h2><p>{item.text}</p></section>)}</div>
  </>
}

const toneLabels: Record<string, string> = { clear: "მარტივი", calm: "მშვიდი", professional: "პროფესიონალური", friendly: "მეგობრული", energetic: "ენერგიული" }

function KnowledgeSection({ title, items, fallback, defaultVoice = false }: { title: string; items: string[]; fallback: string; defaultVoice?: boolean }) {
  return <section className="ws-card ws-knowledge-card"><div className="ws-card-heading"><h2>{title}</h2><Icon name="brand" /></div>{items.length ? <><ul>{items.map((item, i) => <li key={`${item}:${i}`}>{item}</li>)}</ul><span className="ws-provenance"><Icon name="check" />თქვენ მიერ მითითებული ინფორმაცია</span></> : <><p className="ws-muted">{fallback}</p>{defaultVoice ? <span className="ws-provenance">UNDA-ს საწყისი სტილი</span> : <span className="ws-subtle">არ არის მითითებული · მუშაობას არ ბლოკავს</span>}</>}</section>
}

export function SourcesList({ sources }: { sources: DashboardSource[] }) {
  return <div className="ws-source-list">{sources.map((source) => <div className="ws-source-row" key={source.id}><span className="ws-source-icon"><Icon name={source.url ? "globe" : "content"} /></span><div><h3>{source.url ? "ვებსაიტი" : "ბრენდის საწყისი ინფორმაცია"}</h3>{source.url ? <a href={source.url} target="_blank" rel="noreferrer">{source.url} ↗</a> : <p>თქვენ მიერ გადამოწმებული და შენახული პასუხები</p>}<small>{source.capturedAt ? `ბოლოს წაკითხულია: ${displayDate(source.capturedAt, { year: "numeric" })}` : "ჯერ არ წაკითხულა"}</small></div><span className="ws-badge"><Icon name="check" />შენახულია</span></div>)}</div>
}

export function BrandView({ brand, sources, view, dossier, history = [] }: { brand: DashboardBrand; sources: DashboardSource[]; view: string; dossier?: BrandDossier | null; history?: DossierHistoryEntry[] }) {
  const k = brand.knowledge
  const active = ["sources", "history"].includes(view) ? view : "knowledge"
  const description = knowledgeText(k, "identityShortDescription")
  const website = safeSourceUrl(knowledgeText(k, "identityWebsite"))
  if (active === "history" && history.length) return <><PageHeading eyebrow="ბრენდის ისტორია" title="როგორ იცვლებოდა ჩვენი გაგება" description="დადასტურებული ვერსიები ინახება, რომ ცვლილება და მისი საფუძველი ყოველთვის ჩანდეს." /><Link className="ws-text-link" href="/workspace/brand">ბრენდის მიმდინარე ხედვა ↗</Link>{history.map((entry, i) => <section className="ws-card bd-history-entry" key={entry.sessionId}><p className="bd-eyebrow">{i === 0 ? "მოქმედი საფუძველი" : "წინა ვერსია"} · <time dateTime={entry.confirmedAt}>{displayDate(entry.confirmedAt, { year: "numeric", hour: "2-digit", minute: "2-digit" })}</time></p><p>{entry.summary}</p><details className="bd-detail"><summary>შეთავაზებები და არჩეული მიზნები</summary><h3>შეთავაზებები</h3><ul>{entry.offers.map((offer) => <li key={offer}>{offer}</li>)}</ul><h3>მიზნები</h3><ul>{entry.goals.map((goal) => <li key={goal}>{goal}</li>)}</ul></details></section>)}</>
  if (active === "knowledge" && dossier) return <><nav className="ws-tabs"><Link href="/workspace/brand" aria-current="page">ბრენდის ხედვა</Link><Link href="/workspace/brand?view=sources">წყაროები</Link><Link href="/workspace/brand?view=history">ისტორია</Link></nav><BrandBrief key={dossier.sessionId} dossier={dossier} brandId={brand.id} /></>
  return <>{!dossier ? <section className="bd-legacy-banner"><div><h2>გავიცნოთ თქვენი ბრენდი უფრო ღრმად.</h2><p>ბიზნესის ახალი გააზრება, აუდიტორიები, მიზნები და კომუნიკაციის ჩარჩო.</p></div><Link className="bd-button" href={`/onboarding?brand=${encodeURIComponent(brand.id)}`}>ბრენდის გაცნობა ↗</Link></section> : null}<PageHeading eyebrow="თქვენი ბრენდის საფუძველი" title={brand.name} description="რა ვიცით, საიდან ვიცით და რას ვეყრდნობით." /><nav className="ws-tabs ws-brand-tabs" aria-label="ბრენდის ინფორმაცია">{[{ id: "knowledge", label: "ბრენდის ცოდნა" }, { id: "sources", label: "წყაროები" }, { id: "history", label: "ისტორია" }].map((item) => <Link href={`/workspace/brand?view=${item.id}`} key={item.id} aria-current={active === item.id ? "page" : undefined}>{item.label}{item.id === "sources" ? <span className="ws-count">{sources.length}</span> : null}</Link>)}</nav>
    {active === "sources" ? <section className="ws-card"><div className="ws-card-heading"><h2>საიდან ვიცით ბრენდის შესახებ</h2></div><SourcesList sources={sources} /><p className="ws-card-note">ახალი კვირის დაგეგმვამდე UNDA საიტის შენახულ გვერდებს ხელახლა ამოწმებს. თუ გვერდი შეიცვალა ან ვერ გაიხსნა, მის ძველ ჩანაწერს ფაქტის დასადასტურებლად აღარ ვიყენებთ.</p></section> : active === "history" ? <section className="ws-card ws-history"><span className="ws-history-check"><Icon name="check" /></span><div><time dateTime={brand.createdAt}>{displayDate(brand.createdAt, { year: "numeric" })}</time><h2>შეიქმნა ბრენდის საწყისი საფუძველი</h2><p>თქვენ მიერ გადამოწმებული ინფორმაცია შენახულია. საფუძველი ეყრდნობა {sources.length} წყაროს.</p><Link className="ws-text-link" href="/workspace/brand?view=sources">წყაროების ნახვა <Icon name="arrow" /></Link></div></section> : <>
      <section className="ws-card ws-brand-profile"><span className="ws-profile-avatar">{brand.name.slice(0, 1)}</span><div><h2>{brand.name}</h2>{description ? <p>{description}</p> : null}<div className="ws-brand-metadata">{knowledgeText(k, "identityIndustry") ? <span>{knowledgeText(k, "identityIndustry")}</span> : null}{knowledgeList(k, "identityLocations").map((item) => <span key={item}>{item}</span>)}{website ? <a href={website} target="_blank" rel="noreferrer"><Icon name="globe" />{new URL(website).hostname} ↗</a> : null}</div></div><span className="ws-badge"><Icon name="check" />საფუძველი მზადაა</span></section>
      <details className="brief-details"><summary>ბრენდის შენახული დეტალები</summary><div className="ws-knowledge-grid"><KnowledgeSection title="რას ვთავაზობთ" items={knowledgeList(k, "offerPrimaryServices")} fallback="მომსახურება ჯერ არ არის მითითებული." /><KnowledgeSection title="ვის ვესაუბრებით" items={knowledgeList(k, "audiencePrimarySegments")} fallback="აუდიტორია ჯერ არ არის დაზუსტებული. კონკრეტული ასაკი ან ინტერესები არ არის ნავარაუდევი." /><KnowledgeSection title="ხმა და სტილი" items={knowledgeList(k, "voicePrimaryTone").map((tone) => toneLabels[tone] ?? tone)} fallback="მარტივი, მშვიდი და პროფესიონალური კომუნიკაცია." defaultVoice /><KnowledgeSection title="საკომუნიკაციო მიზნები" items={knowledgeList(k, "contentGoals")} fallback="კონკრეტული კვირის პრიორიტეტის დამატება კვირის გვერდიდან შეგიძლიათ." /><KnowledgeSection title="შეზღუდვები" items={knowledgeList(k, "constraintsSensitiveTopics")} fallback="დამატებითი შეზღუდვები არ არის მითითებული." /><KnowledgeSection title="კონტენტის ენა" items={knowledgeList(k, "identityLanguages").map((language) => language === "ka" ? "ქართული" : language === "en" ? "ინგლისური" : language)} fallback="ენა ჯერ არ არის მითითებული." /></div></details>
      <div className="ws-info-line"><Icon name="info" /><p>აქ ნაჩვენებია ბრენდის შექმნისას დადასტურებული ინფორმაცია. ცოდნის დაზუსტება და ახალი წყაროების დამატება შემდეგ ეტაპზე გახდება ხელმისაწვდომი.</p></div>
    </>}
  </>
}

export function ConnectionsView({ sources, ...connections }: { sources: DashboardSource[]; brandName: string; brandId: string; accounts: ConnectionAccountView[]; available: boolean; intentId: string; outcome: string }) {
  const websiteSources = sources.filter((source) => source.url)
  return <><PageHeading eyebrow="ბრენდის კავშირები" title="სოციალური ანგარიშები" description="სოციალური ანგარიშები და წვდომა თქვენს წყაროებზე." />
    <ConnectionsClient key={`${connections.brandId}:${connections.intentId}:${connections.outcome}`} {...connections} />
    {!connections.intentId&&<section className="ws-card"><div className="ws-card-heading"><h2>ვებსაიტის წყაროები</h2><Link className="ws-text-link" href="/workspace/brand?view=sources">ყველა წყარო <Icon name="arrow" /></Link></div>{websiteSources.length ? <SourcesList sources={websiteSources} /> : <EmptyState icon="globe" title="ვებსაიტის წყარო ჯერ არ არის შენახული" compact><p>ბრენდის საფუძველი თქვენს მიერ შევსებულ ინფორმაციას ეყრდნობა.</p></EmptyState>}</section>}</>
}

export function SettingsView({ brand, user, brandCount }: { brand: DashboardBrand; user: { name: string; email: string }; brandCount: number }) {
  return <><PageHeading eyebrow="თქვენი სამუშაო გარემო" title="პარამეტრები" description="სამუშაო სივრცე, ანგარიში და წვდომა." /><div className="ws-settings-grid"><section className="ws-card"><div className="ws-card-heading"><h2>სამუშაო სივრცე</h2><Icon name="brand" /></div><dl className="ws-settings-list"><div><dt>მიმდინარე ბრენდი</dt><dd>{brand.name}</dd></div><div><dt>ბრენდების რაოდენობა</dt><dd>{brandCount}</dd></div><div><dt>ინტერფეისის ენა</dt><dd>ქართული</dd></div><div><dt>კვირის დროის სარტყელი</dt><dd>თბილისი · UTC+4</dd></div></dl></section><section className="ws-card"><div className="ws-card-heading"><h2>ჩემი ანგარიში</h2><Icon name="settings" /></div><div className="ws-settings-body"><h3>{user.name}</h3><p>{user.email}</p><Link className="ws-button ws-button-outline" href="/account">ანგარიშის მართვა <Icon name="arrow" /></Link><small>პაროლი, Google-ით შესვლა და აქტიური სესიები.</small></div></section><section className="ws-card ws-plan-note"><Icon name="info" /><div><h2>გამოწერის მართვა</h2><p>გამოწერის გაუმჯობესება, განახლება და გადახდების ისტორია ანგარიშიდანაა ხელმისაწვდომი.</p></div></section></div></>
}
