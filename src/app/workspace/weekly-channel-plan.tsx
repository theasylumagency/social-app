import { SOCIAL_CHANNEL_NAMES } from "../../core/domain/operating-policy"
import type { WeeklyChannelPlan } from "../../blueprints/social/weekly-planning/channel-plan"

export function WeeklyChannelPlanSummary({ plan }: { plan: WeeklyChannelPlan | undefined }) {
  if (!plan) return null
  const decision = plan.editorial
  return <section className="fp-channel-plan" aria-label="თითოეული არხის კვირის გეგმა">
    {decision && <div className="fp-decisions">
      <section><h4>ვის და როგორ მივწვდებით</h4><p>{decision.audience}</p><p>{decision.reach}</p></section>
      <section><h4>{decision.commercial.channel ? "შეთავაზება · "+SOCIAL_CHANNEL_NAMES[decision.commercial.channel] : "რატომ გადავდეთ შეთავაზება"}</h4>
        <p>{decision.commercial.offerOrReason}</p><p>{decision.commercial.nextStepOrReview}</p></section>
      <section><h4>{decision.promotion.channel ? "რეკლამის რეკომენდაცია · "+SOCIAL_CHANNEL_NAMES[decision.promotion.channel]+" · "+decision.promotion.budgetGel+" ₾" : "რატომ გადავდეთ რეკლამა"}</h4>
        <p>{decision.promotion.rationale}</p><p>{decision.promotion.timingAndReview}</p>
        {decision.promotion.channel && <p>რეკლამის გაშვებას ცალკე თანხმობა სჭირდება.</p>}</section>
    </div>}
    <h3>რას ვგეგმავთ თითოეულ არხზე</h3>
    <div className="fp-decisions">{plan.channels.map(item => <section key={item.channel}>
      <h4>{SOCIAL_CHANNEL_NAMES[item.channel]} · {item.count} პოსტი</h4>
      <p>{item.role}</p>
      {item.count === 0 ? <p className="wp-notice"><strong>რატომ არ ვაქვეყნებთ:</strong> {item.omissionReason}</p> : <p>{item.reason}</p>}
    </section>)}</div>
  </section>
}
