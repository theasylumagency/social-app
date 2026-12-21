/** A price observed in public material, not a promise of stock or a current sale. */
export type ObservedPrice = {
  readonly name: string
  readonly amount: string
  readonly currency: string
  readonly kind: "listed" | "from" | "sale" | "regular" | "range_low" | "range_high"
  readonly sku?: string
  readonly evidence: string
}
