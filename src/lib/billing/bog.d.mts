/** Amounts are positive integers in tetri. IDs are UUIDs. */
type LocalOrder = { id: string; amount: number }
type BankOrder = LocalOrder & { orderId: string }
export type PaymentState = 'approved' | 'pending' | 'declined' | 'refunded' | 'partial'

export function configured(): boolean
export function checkout(order: LocalOrder & { description: string }): Promise<{ orderId: string; url: string }>
export function verifyCallback(raw: string, signature: string): { orderId: string; externalId: string } | null
export function details(order: BankOrder): Promise<PaymentState>
/** Requests a full refund. Confirm completion with details(). */
export function refund(order: BankOrder): Promise<void>

export function acceptsDestination(destination: string): boolean
