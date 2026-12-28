import { CREDIT_UNIT_TETRI, IMAGE_CREDITS, VIDEO_10S_CREDITS, SUBSCRIPTION_PLANS } from "../application/subscriptions/catalog.mjs"

export const postFrequency = "ყოველ კვირას თქვენი მიზნებისა და წინა შედეგების მიხედვით ვგეგმავთ, რომელ ქსელში რამდენი პოსტი გამოვაქვეყნოთ. ერთი პოსტი დაგჭირდებათ თუ მთელი სერია, პაკეტის ფასი უცვლელია."
export const creditPrice = (CREDIT_UNIT_TETRI / 100).toFixed(2).replace(".", ",") + " ₾"

const single = SUBSCRIPTION_PLANS.solo.visualCredits
const videos = Math.floor(single * 0.8 / VIDEO_10S_CREDITS)
const illustrations = (single - videos * VIDEO_10S_CREDITS) / IMAGE_CREDITS

export function CreditGuide() {
  return <>
    <strong>1 ილუსტრაცია — {IMAGE_CREDITS} კრედიტი · 10-წამიანი ვიდეო — {VIDEO_10S_CREDITS} კრედიტი</strong>
    {illustrations > 0 && Number.isInteger(illustrations) && <><br/>ამ ტარიფით Single-ის {single} კრედიტი {videos} ათწამიან ვიდეოსა და {illustrations} ილუსტრაციას ეყოფა.</>}
    <br/>საპილოტე რეჟიმში გეგმის დამტკიცებით იწყება მასში მითითებული AI ვიდეოების შექმნა. კრედიტები მხოლოდ მზა ვიდეოზე ჩამოგეჭრებათ. გამოქვეყნება ცალკე გადაწყვეტილებაა.
  </>
}
