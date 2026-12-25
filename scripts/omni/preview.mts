import { pathToFileURL } from "node:url"

const seconds = 10
const speech = "ორი ერთნაირი ჭიქა? წყვილი კი, ზუსტად ერთნაირი — ვერა. ნახე, სად გაჩერდა ლურჯი მინანქარი. შენ რომელს აირჩევდი?"

// Standard 720p video output only. https://ai.google.dev/gemini-api/docs/pricing#gemini-omni-1.2-flash
export const videoOutputUsd = seconds * 5_792 * 12 / 1_000_000

// Offline body for POST /v1beta/interactions. https://ai.google.dev/gemini-api/docs/omni
export function buildOmniPreview(jpeg?: Uint8Array) {
  if (jpeg && (jpeg[0] !== 0xff || jpeg[1] !== 0xd8 || jpeg[2] !== 0xff ||
    jpeg.at(-2) !== 0xff || jpeg.at(-1) !== 0xd9)) {
    throw new TypeError("Expected JPEG bytes")
  }
  const prompt = [
    "კერამიკის სახელოსნოში, ხის მაგიდაზე, დილის შუქში ორი ხელნაკეთი ჭიქა დგას.",
    ...(jpeg ? ["გამოიყენე თანდართული ფოტო ნიმუშად. შეინარჩუნე ორივე ჭიქის ფორმა, ფერი და მინანქრის ნახატი."] : []),
    "ერთ უწყვეტ კადრში ჯერ ორივე ჭიქა გვაჩვენე. კამერა ნელა მიუახლოვდეს ლურჯ მინანქარს, რომელიც ერთ ჭიქაზე თითქმის ძირამდე ჩამოვიდა, მეორეზე კი კიდესთან გაჩერდა. ბოლოს ორივე ჭიქა გამოჩნდეს.",
    "კადრს მიღმა ერთი ადამიანი თბილი ხმით, ბუნებრივად, ქართულად ამბობს ზუსტად ამ სიტყვებს",
    `„${speech}“`,
    "მხოლოდ ეს ხმა ისმოდეს. მუსიკის გარეშე. ეკრანზე არ გამოჩნდეს ტექსტი, სუბტიტრები ან ლოგო.",
  ].join("\n")
  return {
    model: "gemini-omni-1.2-flash",
    input: jpeg ? [
      { type: "image", mime_type: "image/jpeg", data: Buffer.from(jpeg).toString("base64") },
      { type: "text", text: prompt },
    ] as const : prompt,
    response_format: { type: "video", aspect_ratio: "9:16", resolution: "720p", duration: `${seconds}s` },
  } as const
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { model, input, response_format: format } = buildOmniPreview()
  console.log(`${model} · ${format.duration} · ${format.aspect_ratio} · ${format.resolution}`)
  if (typeof input === "string") console.log(input)
  console.log(`მხოლოდ ვიდეოს სავარაუდო ღირებულება $${videoOutputUsd.toFixed(5)}. არ მოიცავს შეყვანილ მასალას და მოდელის მსჯელობას.`)
  console.log("ლოკალური შემოწმება. მოთხოვნა არ გაგზავნილა. რეალური ხარჯი $0.")
}
