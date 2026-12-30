import type { PostVariant } from "../../blueprints/social/weekly-planning/posts"
import type { OrderView } from "./production-order"

/** A completed order is a receipt, with no quote or editor actions. */
export type PreviousOrder = {
  version: number
  state: "done"
  total: number
  spent: number
  lines: OrderView["lines"]
  posts: { title:string; date:string; variants:PostVariant[]; media:OrderView["media"] }[]
}
