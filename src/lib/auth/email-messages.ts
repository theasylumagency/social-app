import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "./policy"
import { renderEmail, type EmailCopy } from "./email-layout"

// The same values govern the links issued by Better Auth and the copy in both formats.
const verificationHours = 1
const resetMinutes = 30
export const VERIFICATION_SECONDS = verificationHours * 60 * 60
export const RESET_SECONDS = resetMinutes * 60

export function verificationEmail(to: string, url: string) {
  return renderEmail(to, url, {
    subject: "დაადასტურე ელფოსტა UNDA-ში",
    preview: `ბმული მოქმედებს ${verificationHours} საათის განმავლობაში. დადასტურების შემდეგ შედი კაბინეტში.`,
    title: "დაასრულე რეგისტრაცია",
    intro: "UNDA-ში ანგარიშის გასააქტიურებლად დაადასტურე, რომ ეს ელფოსტა შენ გეკუთვნის.",
    action: "ელფოსტის დადასტურება",
    validity: `ბმული მოქმედებს ${verificationHours} საათის განმავლობაში.`,
    detailTitle: "შემდეგი ნაბიჯი",
    details: [
      "როცა დაინახავ შეტყობინებას „ანგარიში წარმატებით დადასტურდა“, აირჩიე „შესვლა“ და მიუთითე შენი ელფოსტა და პაროლი.",
      "თუ ბმულს ვადა გაუვიდა, სცადე ანგარიშში შესვლა. ახალ ბმულს გამოგიგზავნით.",
    ],
    notice: "თუ რეგისტრაცია შენ არ დაგიწყია, ბმულს ნუ გახსნი. შეგიძლია ეს წერილი წაშალო.",
  })
}

export function passwordEmail(to: string, url: string) {
  return renderEmail(to, url, {
    subject: "UNDA — პაროლის დაყენება",
    preview: `ბმული ერთჯერადია და ${resetMinutes} წუთის განმავლობაში მოქმედებს.`,
    title: "დააყენე ახალი პაროლი",
    intro: `შეგიძლია ანგარიშს პაროლი დაამატო ან არსებული შეცვალო. ახალი პაროლის სიგრძე ${PASSWORD_MIN_LENGTH}-დან ${PASSWORD_MAX_LENGTH} სიმბოლომდე უნდა იყოს.`,
    action: "პაროლის დაყენება",
    validity: `ბმული ერთჯერადია და ${resetMinutes} წუთის განმავლობაში მოქმედებს.`,
    detailTitle: "პაროლის შენახვის შემდეგ",
    details: [
      "ყველა მოწყობილობაზე ხელახლა შესვლა დაგჭირდება. თუ აქამდე Google-ით შედიოდი, ამ გზით შესვლას ისევ შეძლებ.",
    ],
    notice: "თუ ეს შენ არ მოგითხოვია, ბმულს ნუ გახსნი. ამ წერილის მიღებით პაროლი არ იცვლება.",
  })
}

const firstStudy = {
  detailTitle: "ერთი ბრენდის უფასო კვლევა",
  details: [
    "გახსენი „ჩემი კვლევები“ და მიუთითე ვებსაიტი. თუ საიტი არ გაქვს, ჩაწერე ბრენდის სახელი და მოკლედ აღწერე, რას აკეთებ და ვისთვის.",
    "გადაამოწმე მონაცემები და აირჩიე „კვლევის დაწყება“. ბრენდის პირველადი შეფასება, სტრატეგია და პირველი კვირის გეგმა კაბინეტში შეინახება.",
  ],
  notice: "უფასო კვლევა ერთჯერადია. მისი დაწყება ფასიანი პაკეტის ჩართვამდე შეგიძლია. ბარათი არ გჭირდება.",
} satisfies Pick<EmailCopy, "detailTitle" | "details" | "notice">

function greeting(name: string) {
  const display = name.replace(/\s+/gu, " ").trim()
  // A registration name is user supplied. Keep links and email addresses out of the greeting.
  return display && display.length <= 80 && /^[\p{L}\p{M} '’–-]+$/u.test(display)
    ? `გამარჯობა, ${display}!` : "გამარჯობა!"
}

export function welcomeEmail(user: { email: string; name: string }, origin: string, via: "email" | "social", provider?: string) {
  const confirmed = via === "email"
  const signIn = provider === "google" ? "Google-ით" : provider === "github" ? "GitHub-ით" : "იმავე ანგარიშით"
  return renderEmail(user.email, confirmed ? `${origin}/login` : origin, {
    subject: confirmed ? "UNDA — რეგისტრაცია წარმატებით დასრულდა" : "კეთილი იყოს შენი მობრძანება UNDA-ში",
    preview: confirmed
      ? "ელფოსტა დადასტურებულია. გაიგე, როგორ დაიწყო შენი ბრენდის კვლევა."
      : "შენი კაბინეტი მზადაა. გაიგე, როგორ დაიწყო კვლევა ვებსაიტით ან მის გარეშე.",
    title: confirmed ? "შენი ანგარიში გააქტიურდა" : "შენი კაბინეტი მზადაა",
    intro: greeting(user.name) + (confirmed
      ? " ელფოსტა დადასტურებულია. კაბინეტში შესასვლელად გამოიყენე პაროლი, რომელიც რეგისტრაციისას აირჩიე."
      : ` რეგისტრაცია დასრულდა. შემდეგშიც ${signIn} შედი. თუ ელფოსტით შესვლაც გსურს, გახსენი „პარამეტრები“ და დაამატე პაროლი.`),
    action: confirmed ? "კაბინეტში შესვლა" : "კაბინეტის გახსნა",
    ...firstStudy,
  })
}
