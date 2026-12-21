import type { BrandUnderstanding } from "../brand-discovery/model"
import type { PostAsset, PostOutline } from "./posts"

/** The planner classifies the use of the image. This records a requirement,
 * never ownership, consent, availability, or a claim that we saw the image. */
export type VisualSource = "none" | "client_original" | "illustrative"
export type VisualBrand = Pick<BrandUnderstanding, "summary" | "offers"> | null | undefined

// High-signal markers for legacy weeks and as a second check on the planner.
// The model also has to classify visual products outside these examples.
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

export function needsClientOriginal(post: PostOutline, brand?: VisualBrand): boolean {
  if (post.format === "text") return false
  if (post.visual.source === "client_original" || visualProductBrand(brand) || visibleGame(post)) return true
  // A mixed catalog may have a visual line even if the brand summary omits it.
  // Do not treat "paper art" or "graphic design" in styling notes for an
  // unrelated scene as the business's product. Check the actual job instead.
  return [post.title, post.brief?.job, post.brief?.takeaway].some(t => !!t && visualSector.test(t))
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
