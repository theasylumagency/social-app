// Server-only BOG Payments API. A checkout buys one fixed term and never saves a card.
import crypto from 'node:crypto'

const origin = 'https://app.unda.pro'
const api = 'https://api.bog.ge/payments/v1'
const oauth = 'https://oauth2.bog.ge/auth/realms/bog/protocol/openid-connect/token'
const isUuid = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)

// https://api.bog.ge/docs/payments/standard-process/callback
const publicKey = crypto.createPublicKey(`-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAu4RUyAw3+CdkS3ZNILQh
zHI9Hemo+vKB9U2BSabppkKjzjjkf+0Sm76hSMiu/HFtYhqWOESryoCDJoqffY0Q
1VNt25aTxbj068QNUtnxQ7KQVLA+pG0smf+EBWlS1vBEAFbIas9d8c9b9sSEkTrr
TYQ90WIM8bGB6S/KLVoT1a7SnzabjoLc5Qf/SLDG5fu8dH8zckyeYKdRKSBJKvhx
tcBuHV4f7qsynQT+f2UYbESX/TLHwT5qFWZDHZ0YUOUIvb8n7JujVSGZO9/+ll/g
4ZIWhC1MlJgPObDwRkRd8NFOopgxMcMsDIZIoLbWKhHVq67hdbwpAq9K9WMmEhPn
PwIDAQAB
-----END PUBLIC KEY-----`)

// Stored URLs and fresh responses pass the same allowlist, even after
// another provider is chosen for new payments.
export function acceptsDestination(destination) {
  if (typeof destination !== 'string' || !destination.startsWith('https://payment.bog.ge/') || !URL.canParse(destination)) return false
  const url = new URL(destination)
  return url.origin === 'https://payment.bog.ge' && !url.username && !url.password && !url.hash &&
    url.searchParams.getAll('order_id').length === 1 && isUuid(url.searchParams.get('order_id'))
}

export function configured() {
  return Boolean(process.env.BOG_CLIENT_ID?.trim() && process.env.BOG_CLIENT_SECRET?.trim())
}

// Never propagate provider response bodies, credentials or raw network exceptions.
async function request(url, init) {
  let response
  try {
    response = await fetch(url, {
      ...init, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000),
    })
    if (response.ok) return await response.json()
    await response.body?.cancel()
  } catch {
    throw Error('BOG request failed')
  }
  throw Error('BOG HTTP ' + response.status)
}

async function authorize() {
  if (!configured()) throw Error('BOG configuration missing')
  const credentials = process.env.BOG_CLIENT_ID.trim() + ':' + process.env.BOG_CLIENT_SECRET.trim()
  const auth = await request(oauth, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: 'Basic ' + Buffer.from(credentials).toString('base64'),
    },
    body: 'grant_type=client_credentials',
  })
  if (typeof auth?.access_token !== 'string' || !/^\S+$/.test(auth.access_token)) {
    throw Error('BOG authentication failed')
  }
  return 'Bearer ' + auth.access_token
}

// Retrying an uncertain write must reuse the same key, including across process restarts.
function write(path, authorization, id, body) {
  const bytes = crypto.createHash('sha256').update(path + ':' + id).digest()
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const key = [[0,4], [4,6], [6,8], [8,10], [10,16]]
    .map(([start,end]) => bytes.toString('hex', start, end)).join('-')
  return request(api + path, {
    method: 'POST',
    headers: {
      Authorization: authorization, 'Content-Type': 'application/json',
      'Accept-Language': 'ka', 'Idempotency-Key': key,
    },
    body: JSON.stringify(body),
  })
}

// Compare currency as integer tetri, without rounding a malformed bank receipt.
function tetri(value) {
  const match = (typeof value === 'number' || typeof value === 'string') &&
    /^(\d+)(?:\.(\d{1,2})0*)?$/.exec(String(value))
  if (!match) throw Error('BOG invalid amount')
  const amount = Number(match[1] + (match[2] ?? '').padEnd(2, '0'))
  if (!Number.isSafeInteger(amount)) throw Error('BOG invalid amount')
  return amount
}

function validate(id, amount) {
  if (!isUuid(id) || !Number.isSafeInteger(amount) || amount < 1 || tetri(amount / 100) !== amount) {
    throw Error('BOG invalid order')
  }
}

export async function checkout({ id, amount, description }) {
  validate(id, amount)
  if (typeof description !== 'string' || !description.trim()) throw Error('BOG missing description')
  const back = origin + '/payment/bog/' + id
  const data = await write('/ecommerce/orders', await authorize(), id, {
    callback_url: origin + '/api/billing/bog/callback',
    external_order_id: id,
    capture: 'automatic',
    payment_method: ['card'],
    purchase_units: {
      currency: 'GEL', total_amount: amount / 100,
      basket: [{ product_id: 'unda-social', description, quantity: 1, unit_price: amount / 100 }],
    },
    redirect_urls: { success: back, fail: back },
  })
  const orderId = data?.id
  const href = data?._links?.redirect?.href
  if (!isUuid(orderId) || !acceptsDestination(href)) throw Error('BOG invalid checkout')
  const url = new URL(href)
  if (url.searchParams.get('order_id') !== orderId) throw Error('BOG invalid checkout')
  return { orderId, url: url.href }
}

// Verify the original request before parsing. Return identifiers only.
// Neither callback status nor a browser redirect authorizes access.
export function verifyCallback(raw, signature) {
  if (typeof raw !== 'string' || typeof signature !== 'string' ||
      !/^[A-Za-z0-9+/_-]{342}(?:==)?$/.test(signature)) return null
  try {
    if (!crypto.verify('RSA-SHA256', Buffer.from(raw), publicKey, Buffer.from(signature, 'base64'))) return null
    const event = JSON.parse(raw)
    const { order_id: orderId, external_order_id: externalId } = event?.body ?? {}
    if (event?.event !== 'order_payment' || !isUuid(orderId) || !isUuid(externalId)) return null
    return { orderId, externalId }
  } catch {
    return null
  }
}

async function receipt({ id, amount, orderId }) {
  validate(id, amount)
  if (!isUuid(orderId)) throw Error('BOG invalid order ID')
  const authorization = await authorize()
  const data = await request(api + '/receipt/' + orderId, {
    method: 'GET', headers: { Authorization: authorization },
  })
  const units = data?.purchase_units
  if (data?.order_id !== orderId || data.external_order_id !== id ||
      units?.currency_code !== 'GEL' || tetri(units.request_amount) !== amount) {
    throw Error('BOG receipt mismatch')
  }
  const key = data.order_status?.key
  const returned = tetri(units.refund_amount ?? 0)
  let state
  switch (key) {
    case 'completed':
      if (data.capture !== 'automatic' || tetri(units.transfer_amount) !== amount || returned !== 0 ||
          (data.payment_detail?.code != null && String(data.payment_detail.code) !== '100')) {
        throw Error('BOG settlement mismatch')
      }
      state = 'approved'
      break
    case 'refunded':
      if (returned !== amount) throw Error('BOG refund mismatch')
      state = 'refunded'
      break
    case 'refunded_partially':
      if (returned <= 0 || returned >= amount) throw Error('BOG refund mismatch')
      state = 'partial'
      break
    case 'rejected':
      if (tetri(units.transfer_amount ?? 0) !== 0 || returned) throw Error('BOG settlement mismatch')
      state = 'declined'
      break
    case 'created':
    case 'processing':
    case 'refund_requested':
    case 'auth_requested':
    case 'blocked':
    case 'partial_completed':
      state = 'pending'
      break
    default:
      throw Error('BOG unknown order status')
  }
  return { state, refundRequested: key === 'refund_requested', authorization }
}

export async function details(order) {
  return (await receipt(order)).state
}

// Acknowledgement is asynchronous. Only a subsequent receipt proves a full refund.
export async function refund(order) {
  const { state, refundRequested, authorization } = await receipt(order)
  if (state === 'refunded' || refundRequested) return
  if (state !== 'approved') throw Error('BOG order not refundable')
  // Omitting the amount requests a full refund.
  const result = await write('/payment/refund/' + order.orderId, authorization, order.id, {})
  if (result?.key !== 'request_received') throw Error('BOG refund unconfirmed')
}
