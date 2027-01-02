import { regularFeedPilot } from "../regular-feed"
import type { BrandUnderstanding } from "../brand-discovery/model"
import type { PostAsset, PostOutline } from "./posts"

/** The planner classifies the use of the image. This records a requirement,
 * never ownership, consent, availability, or a claim that we saw the image. */
export type VisualSource = "none" | "client_original" | "illustrative"
export type VisualBrand = Pick<BrandUnderstanding, "summary" | "offers"> | null | undefined

// A sector is only a fallback for legacy briefs without a source decision.
// Match Georgian stems (including inflections) and English whole words.
const visualSector = /(?:^|[^\p{L}])(?:მხატვარ|მხატვრ|ფერწერ|ნახატ|ხელოვნებ|დიზაინ|ტანსაცმ|სამოს|შარფ|აბრეშუმ|სამკაულ|კერძებ|საკვებ|რესტორან|საკონდიტრო|საცხობ|სამზარეულო|ფოტოგრაფ|კერამიკ|(?:art|artists?|artworks?|paintings?|photography|sculptures?|design|clothing|apparel|fashion|garments?|scarves|scarf|silk|jewell?ery|food|restaurants?|bakeries|bakery|pastries|cuisine|ceramics?)(?![\p{L}]))/iu

export function visualProductBrand(brand: VisualBrand): boolean {
  return !!brand && [brand.summary, ...(brand.offers ?? []).map(o => o.name)].some(t => visualSector.test(t))
}

/** High-confidence in-frame activity. Do not force an upload on ordinary text
 * about an artist, or allow a visual game to disappear into a text fallback. */
export function imageActivity(text: string) {
  const visual = /(?:ნახატ(?:ზე|ში|ის)|ფოტო(?:ზე|ში)|სურათ(?:ზე|ში)|ილუსტრაციაზე|(?:this|the) (?:painting|photo|picture|image)\b)/iu
  const action = /(?:იპოვ|მოძებნ|გამოიცან|ამოიცან|მონახ|დააკვირდ|დათვალ|ამოარჩი|გამოცან|\b(?:spot|find|guess|count|locate|pick out)\b)/iu
  return visual.test(text) && action.test(text)
}

const visibleGame = (p: PostOutline) => [p.title, p.brief?.job, p.brief?.takeaway, ...(p.brief?.points ?? [])]
  .some(t => !!t && imageActivity(t))

// Judge the particular depiction. A bakery may send an illustrated greeting.
// A picture presented as its own cake, work or result still requires evidence.
const specificDepiction = /(?:ჩვენ[ის]?\s+(?:ნამუშევ|კოლექცი|ნახატ|კერძ|ტორტ|პროდუქტ)|(?:ნამდვილი|რეალური|ორიგინალი|ზუსტი)\s+(?:ფოტო|პროდუქტ|ნამუშევ|მოდელ|დემონსტრაცი|შედეგ|კადრ)|პორტფოლიო|მანამდე და შემდეგ|\b(?:our|actual|authentic|real|original|exact)\s+(?:cake|product|work|artwork|painting|dish|photograph|photo|result|demonstration|model|footage)|\bportfolio\b|\bbefore\s*(?:and|\/)\s*after\b)/iu

// Reader activity alone cannot identify an invented drawing. Require affirmative
// evidence about both the scene and how the clue will be made in this visual.
const drawn = /(?:ილუსტრაცი|ილუსტრირებ|დახატ|ნახატ|დახაზ|ჩახატ|\b(?:drawn|draw|drawing|illustrat(?:e|ed|ion|ive)|cartoon|sketch)\b)/iu
const imagined = /(?:გამოგონილ|წარმოსახვით|მოგონილ|პირობით|ფანტაზიურ|ზღაპრულ|შეთხზულ|\b(?:fictional|imaginary|invented|imagined|make-believe|made-up)\b)/iu
// A proposal can also describe the puzzle by construction: a drawn map or
// overhead scene with the trail or clue embedded directly in the drawing.
const drawnLayout = /(?:რუკა|რუკის|ზემოდან|ზედხედი|ლაბირინთ|\b(?:map|overhead|top-down|maze)\b)/iu
const embeddedClue = /(?:მინიშნებ|დამალულ|დამალეთ|ნაკვალევ|ნაფეხურ|კვალს|\b(?:hidden|clue|trail|footprints?|tracks?)\b)/iu
const puzzle = /(?:თავსატეხ|გამოცან|გამოიცან|ამოიცან|იპოვ|მოძებნ|მონახ|დათვალ|ამოარჩი|აღმოაჩ|დააკვირდ|მივყვ|მიჰყვ|ლაბირინთ|\b(?:puzzle|riddle|maze|spot|find|guess|locate|count)\b)/iu
// A count of objects is not a model number. Match attached identifiers or
// labelled measurements, not the last letter of a word before a number.
const realSubject = /(?:ფოტო|მხატვრ|ხელმოწერ|ნამუშევ|ნამდვილ|რეალურ|არსებულ|დოკუმენტ|მტკიცებულ|პროდუქტ|მოდელ|ლოგო|ზომებ|გაზომ|ტექნიკურ|სერიულ|დემონსტრაცი|\b(?:photo\w*|artworks?|paintings?|artist|signature|actual|real|existing|evidence|products?|models?|logos?|dimensions?|measurements?|technical|serial|demonstrations?)\b|\p{L}-?\d{2,}\b|(?:^|[^\p{L}])[a-z]{1,5}\s+\d{2,}[A-Z]+\b|\d+\s*(?:სმ|მმ|კგ|cm\b|mm\b|kg\b))/iu
const originalTask = /(?:ფოტოზე|ფოტოში|ხელმოწერ|ნამუშევ|მტკიცებულ|\b(?:photographs?|photos?|artworks?|paintings?|signature|evidence)\b)/iu

/** Eligibility for a new composition is separate from permission to replace
 * media in a saved post. A client_original decision always remains locked. */
export function illustratedPuzzle(post: PostOutline): boolean {
  const v = post.visual
  if (!regularFeedPilot || post.contrast || !v?.frames?.length ||
      (v.source !== "illustrative" && v.source !== "client_original") ||
      (v.producer && v.producer !== "illustrator")) return false
  if (!(post.format === "image" && v.kind === "graphic" ||
        (post.format === "carousel" || post.format === "story") && v.kind === "slides")) return false
  const scene = [v.description, ...v.frames].join("\n").normalize("NFKC")
  const subject = [post.title, post.brief?.job, post.brief?.takeaway, ...(post.brief?.points ?? []), scene].join("\n")
  const plannedClue = drawnLayout.test(scene) && embeddedClue.test(scene)
  return drawn.test(scene) && (imagined.test(scene) && puzzle.test(subject) || plannedClue)
    && !specificDepiction.test(subject) && !originalTask.test(subject) && !realSubject.test(scene)
}

export function needsClientOriginal(post: PostOutline, brand?: VisualBrand): boolean {
  if (post.format === "text") return false
  if (post.visual.source === "client_original" || (visibleGame(post) && !illustratedPuzzle(post))) return true
  return requiresSpecificDepiction(post, brand)
}

export function requiresSpecificDepiction(post: PostOutline, brand?: VisualBrand): boolean {
  const task = [post.title, post.brief?.job, post.brief?.takeaway]
  if (post.visual.source !== "illustrative" && (visualProductBrand(brand) ||
      task.some(t => !!t && visualSector.test(t)))) return true
  const frames = [post.visual.description, ...(post.visual.frames ?? [])].filter(Boolean)
  if ([...task, ...frames].some(t => !!t && specificDepiction.test(t))) return true
  // Match specific model names in the visual description, never an offer category.
  const normalize = (text: string) => text.normalize("NFKC").toLowerCase().trim().replace(/\s+/gu," ")
  const scene = frames.map(normalize).join("\n")
  return (brand?.offers ?? []).some(({ name }) => {
    const product = normalize(name)
    return product.length >= 4 && /\p{N}/u.test(product) && /\p{L}/u.test(product) && scene.includes(product)
  })
}

export function validateVisualSource(post: PostOutline, brand?: VisualBrand): string[] {
  if (post.format === "text" && visibleGame(post)) return ["Include the actual visual clue in this post. A text-only game or external link is insufficient."]
  if (post.format === "text") return post.visual.source === "none" ? [] : ["Text must have visual.source none."]
  if (needsClientOriginal(post, brand) && post.visual.source !== "client_original")
    return ["Use client_original and name the actual work, product or detail required in the visual brief. Never substitute a generated image."]
  if (post.visual.source !== "illustrative" && post.visual.source !== "client_original")
    return ["Choose a primary source for this visual."]
  return []
}

export const ORIGINAL_REQUIRED = "მთავარი გამოსახულებისთვის ატვირთეთ ბრენდის ნამდვილი მასალა. AI-ის ილუსტრაცია მას ვერ ჩაანაცვლებს."

/** The old attach endpoint stored generated assets with a reserved name.
 * An unrecognised name is never proof of authenticity. Owner confirmation is
 * separate, bound to this particular upload, post and revision. */
export function markedGenerated(asset: Pick<PostAsset, "name">) {
  return /^AI-[0-9a-f]{8}\.webp$/i.test(asset.name)
}
