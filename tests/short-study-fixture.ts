import { effectiveRequest } from "./context-request-fixture"
import type { StudyBuyers, StudyEdit, StudySample } from "../src/blueprints/social/study/model"
import { note, understanding } from "./brand-discovery-fixture"
import { strategyProposal } from "./social-strategy-fixture"

export { note }
export const market = {
  competitors: [
    { name: "Second Life", url: "https://www.secondlife.ge/repair", offer: "ტყავის ჩანთების შეკეთება.", price: "60 ₾-დან", contrast: "ფასს წინასწარ აცხადებს, ფოტოთი შეფასებას კი არ სთავაზობს." },
    { name: "Invented", url: "https://invented.ge/", offer: "გამოგონილი.", price: "10 ₾", contrast: "არავინ უნახავს." },
  ],
  social: ["https://www.facebook.com/workshop.ge", "https://www.facebook.com.evil.ge/x"],
  patterns: [{ fact: "სახელოსნოები შეკეთებამდე და შემდეგ გადაღებულ კადრებს აჩვენებენ.", url: "https://secondlife.ge/blog" }],
}
export const visited = ["https://secondlife.ge/repair?utm=1", "https://www.facebook.com/workshop.ge"]
export const buyers: StudyBuyers = {
  buyers: [
    { name: "საყვარელი ჩანთის პატრონი", moment: "ჩანთას სახელური გაუტყდა, ახალი კი ისეთი აღარ იყიდება.", question: "ღირს მისი გადარჩენა?", alternatives: ["Second Life", "ახლის ყიდვა"],
      hesitation: "ეშინია, რომ შეკეთება კვალს დატოვებს.", answer: "ფოტოს გაგზავნით წინასწარ გაიგებს, რა გამოვა.", offerKeys: ["o1"], priceIds: [] },
    { name: "საჩუქრის მემკვიდრე", moment: "ბაბუის ფეხსაცმელი კარადაში იპოვა და ჩაცმა უნდა.", question: "არ გააფუჭებენ?", alternatives: ["კარადაში დატოვება"],
      hesitation: "ძველი ფაქტურის დაკარგვა აშინებს.", answer: "სახელოსნო პატინას ინარჩუნებს.", offerKeys: ["o1"], priceIds: [] },
  ],
  difference: "Second Life ფასს წინასწარ აცხადებს, შენ კი ფოტოთი აფასებ ნივთს და ძველ ფაქტურას ინარჩუნებ.",
  questions: ["რომელი ნივთი მოაქვთ ყველაზე ხშირად?"],
}
const caption = "ფეხსაცმელს ერთი ნაკეცი ჰქონდა, მარცხენა ცერთან. ოსტატმა ჰკითხა, საიდანო. ასე იცოდა მოხრა ბაბუამ, როცა ვაშლს კრეფდა. ნაკეცი დარჩა. ძაფი შეიცვალა."
export const sample: StudySample = {
  ideas: [
    { title: "ნაკეცი დარჩა", idea: "ოსტატი ნაკეცს ტოვებს, რადგან ის პატრონის სიარულს ინახავს.", anchor: "ნაკეცი ცერთან" },
    { title: "ჯიბის არქეოლოგია", idea: "რას პოულობენ ძველი ჩანთის სარჩულში.", anchor: "სარჩული" },
    { title: "მარჯვენა ყოველთვის უფრო ცვდება", idea: "ქუსლი ყვება, ვინ სად ჩქარობდა.", anchor: "ქუსლი" },
  ],
  chosen: 0,
  post: { channel: "facebook", format: "image", title: "ნაკეცი დარჩა", caption, frames: [], visual: "ძველი ფეხსაცმლის ნაკეცი ახლოდან, ფანჯრის შუქზე.", why: "ელაპარაკება მას, ვისაც ფაქტურის დაკარგვა აშინებს." },
}
export const edit: StudyEdit = {
  buyers: buyers.buyers.map(({ name, moment, question, alternatives, hesitation, answer }) => ({ name, moment, question, alternatives, hesitation, answer })),
  difference: buyers.difference, ideas: sample.ideas.map(({ title, idea }) => ({ title, idea })),
  post: { title: sample.post.title, caption: caption.replace("ძაფი შეიცვალა.", "მხოლოდ ძაფი შეიცვალა."), frames: [], visual: sample.post.visual, why: sample.post.why },
  fixes: ["ბოლო წინადადება დაზუსტდა"],
}

type Request = { model: string; reasoning?: { effort: string }; tools?: { type: string }[]; text: { format: { name: string } }; input: string; instructions: string }
/** Answers the provider the way the real endpoint does, keyed by the stage name. */
export function provider(requests: Request[], change: Partial<Record<string, (request: Request) => unknown>> = {}): typeof fetch {
  return async (url, init) => {
    if (String(url) !== "https://api.openai.com/v1/responses") throw new TypeError("fetch failed")
    const request = effectiveRequest(String(init?.body)) as Request, step = request.text.format.name.replace(/^brand_/, "")
    requests.push(request)
    const answers: Record<string, () => unknown> = {
      presentation: () => ({ questionKeys: ["q1"], title: "რას ინარჩუნებს სახელოსნო", lead: "აქ ტყავს აღადგენენ.", basis: "interpretation", refs: ["e1"], blocks: [] }),
      understanding: () => understanding, study_market: () => market, study_buyers: () => buyers, study_post: () => sample, study_editor: () => edit,
      social_strategy: () => ({ ...strategyProposal(),
        channels: [...strategyProposal().channels, { channel: "linkedin", action: "doNotUse", role: "არ არის საჭირო", reason: "ნივთის პატრონები სახელოსნოს აქ არ ეძებენ." }], reconnaissance: ["facebook", "instagram", "linkedin"].map(channel => ({ channel, status: "unknown", observation: "გვერდი არ ჩანს.",
        sourceUrl: (JSON.parse(request.input) as { socialSources: { channel: string; url: string | null }[] }).socialSources.find(s => s.channel === channel)!.url, excerpt: null })) }),
    }
    const answer = (change[step] ?? answers[step])?.(request)
    if (answer === undefined) return new Response("{}", { status: 400 })
    return Response.json({ status: "completed", usage: { input_tokens: 1000, output_tokens: 100 }, output: [
      ...(request.tools ? [{ type: "web_search_call", action: { type: "search", sources: visited.map(url => ({ url })) } }, { type: "web_search_call", action: { type: "open_page", url: visited[0] } }] : []),
      { type: "message", content: [{ type: "output_text", text: JSON.stringify(answer) }] }] })
  }
}
