import { displayDate } from "../../application/dashboard/model"
import type { PlanningView, PreparationItem } from "../../blueprints/social/weekly-planning/model"

const owners = { brand: "ბრენდი", production: "მასალის მომზადება", editor: "რედაქტორი", specialist: "სპეციალისტი" }
export type PreparationResponse = { revision: string; text: string | null }

export function WeeklyPreparation({ view, disabled, onSave }: {
  view: PlanningView
  disabled: boolean
  onSave: (response: PreparationResponse) => void
}) {
  if (!view.preparation?.length || view.posts?.status !== "ready") return null
  const posts = view.posts.payload.outline?.posts
  const tasks = view.preparation
  const remaining = tasks.filter(t => !t.answer).length
  const prompt = (task: PreparationItem) => task.id.endsWith("-original")
    ? "რომელი ორიგინალი გამოიყენეთ და რის საფუძველზე გაქვთ მისი გამოქვეყნების უფლება?"
    : task.owner === "specialist"
    ? "რომელმა სპეციალისტმა გადაამოწმა და რა დასკვნა მოგვცა?"
    : "რა გადაამოწმეთ და რას ეყრდნობით?"
  return <section className="wp-concerns wp-preparation" aria-labelledby="wp-preparation-title">
    <h2 id="wp-preparation-title">ამ კვირის მოსამზადებელი საკითხები</h2>
    <p role="status">{remaining ? `გადასამოწმებელია ${remaining} საკითხი. თითოეული პასუხი ვრცელდება მის ქვეშ ჩამოთვლილ პოსტებზე.` : "ყველა საკითხი გადამოწმებულია."}</p>
    <p>პასუხი ინახება მხოლოდ ამ ვერსიისთვის. ტექსტის ან გამოსახულების შეცვლისას შესაბამის საკითხს თავიდან გადავამოწმებთ.</p>
    {tasks.map(task => <article key={task.revision}>
      <strong>{owners[task.owner]} · {displayDate(task.deadline)} · {task.answer ? "დადასტურებულია" : "გადასამოწმებელია"}</strong>
      <p>{task.action}</p>
      <ul>{task.postKeys.map(key => <li key={key}>{key.slice(1)}. {posts?.[Number(key.slice(1)) - 1]?.title}</li>)}</ul>
      {task.answer ? <>
        <p>{task.answer}</p>
        {!view.posts?.approvedAt ? <button type="button" className="wp-text-link" disabled={disabled}
          onClick={() => onSave({ revision: task.revision, text: null })}>დადასტურების გაუქმება</button> : null}
      </> : <>
        <p>თუ პირობა ვერ შესრულდა, ალტერნატივაა — {task.fallback}</p>
        {task.invalid ? <strong>მოითხოვეთ გეგმის დაზუსტება.</strong>
          : task.needsMedia ? <strong>{task.id.endsWith("-original")
            ? "ატვირთეთ ნებადართული მასალა. შეცვალეთ ადრე გენერირებული გამოსახულებებიც."
            : "ჯერ პოსტს დაურთეთ ყველა საჭირო გამოსახულება."}</strong>
          : <form onSubmit={event => {
            event.preventDefault()
            onSave({ revision: task.revision, text: String(new FormData(event.currentTarget).get("text") ?? "") })
          }}>
            <label>{prompt(task)}<textarea name="text" required minLength={4} maxLength={600} rows={2} disabled={disabled} /></label>
            <button className="wp-button" disabled={disabled}>ვადასტურებ ამ პირობის შესრულებას</button>
          </form>}
      </>}
    </article>)}
  </section>
}
