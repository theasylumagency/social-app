import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import * as bog from '../src/lib/billing/bog.mjs'

const id = 'cf663650-c43a-48f9-9773-57de9c280843'
const orderId = 'a767a276-cddd-43ec-9db3-9f9b39eee02d'
const order = { id, amount: 100, orderId }
const offer = { id, amount: 100, description: 'UNDA Social / ერთი თვე' }
const oauth = 'https://oauth2.bog.ge/auth/realms/bog/protocol/openid-connect/token'
const api = 'https://api.bog.ge/payments/v1'
const url = 'https://payment.bog.ge/?order_id=' + orderId
const auth = { access_token: 'fake-token', token_type: 'Bearer' }
const hosted = { id: orderId, _links: { redirect: { href: url } } }
const originalEnv = { BOG_CLIENT_ID: process.env.BOG_CLIENT_ID, BOG_CLIENT_SECRET: process.env.BOG_CLIENT_SECRET }

// All requests are intercepted in this test process, even if its parent has live credentials.
let calls, replies
beforeEach(t => {
  process.env.BOG_CLIENT_ID = 'fake-id'
  process.env.BOG_CLIENT_SECRET = 'fake-secret'
  calls = []
  replies = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, ...init, headers: new Headers(init.headers) })
    const reply = replies.shift()
    if (reply instanceof Error) throw reply
    if (reply instanceof Response) return reply
    return Response.json(reply)
  })
})
afterEach(() => {
  for (const [name, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

function receipt(key = 'completed', units = {}) {
  return {
    order_id: orderId, external_order_id: id, capture: 'automatic', order_status: { key },
    purchase_units: { request_amount: '1.0', transfer_amount: '1.00', refund_amount: '0', currency_code: 'GEL', ...units },
    payment_detail: { code: '100', transfer_method: { key: 'card' } },
  }
}

test('missing credentials or invalid inputs fail before making any request', async () => {
  assert.equal(bog.configured(), true)
  for (const amount of [0, -1, 1.25, '100', NaN, Infinity, 1e16]) {
    await assert.rejects(bog.checkout({ ...offer, amount }), /invalid order/)
  }
  await assert.rejects(bog.checkout({ ...offer, id: '/outside' }), /invalid order/)
  await assert.rejects(bog.details({ ...order, orderId: '../elsewhere' }), /invalid order/)
  process.env.BOG_CLIENT_SECRET = '  '
  assert.equal(bog.configured(), false)
  await assert.rejects(bog.checkout(offer), /configuration missing/)
  assert.equal(calls.length, 0)
})

test('1 GEL card checkout is one-time, with server callback and neutral return URLs', async () => {
  replies.push(auth, hosted)
  assert.deepEqual(await bog.checkout(offer), { orderId, url })
  const [login, create] = calls
  assert.equal(login.url, oauth)
  assert.equal(login.method, 'POST')
  assert.equal(login.headers.get('content-type'), 'application/x-www-form-urlencoded')
  assert.equal(login.headers.get('authorization'), 'Basic ' + Buffer.from('fake-id:fake-secret').toString('base64'))
  assert.equal(login.body, 'grant_type=client_credentials')
  assert.equal(create.url, api + '/ecommerce/orders')
  assert.equal(create.method, 'POST')
  assert.equal(create.headers.get('authorization'), 'Bearer fake-token')
  assert.equal(create.headers.get('accept-language'), 'ka')
  assert.equal(create.headers.get('content-type'), 'application/json')
  for (const call of calls) {
    assert.equal(call.cache, 'no-store')
    assert.equal(call.redirect, 'error')
    assert.ok(call.signal instanceof AbortSignal)
  }
  const back = 'https://app.unda.pro/payment/bog/' + id
  assert.deepEqual(JSON.parse(create.body), {
    callback_url: 'https://app.unda.pro/api/billing/bog/callback',
    external_order_id: id, capture: 'automatic', payment_method: ['card'],
    purchase_units: {
      currency: 'GEL', total_amount: 1,
      basket: [{ product_id: 'unda-social', quantity: 1, unit_price: 1, description: offer.description }],
    },
    redirect_urls: { fail: back, success: back },
  })
})

test('a retry after an uncertain response reuses the key, a new order gets a new key', async () => {
  replies.push(auth, new Error('timeout'), auth, hosted, auth, hosted)
  await assert.rejects(bog.checkout(offer), /request failed/)
  await bog.checkout(offer)
  await bog.checkout({ ...offer, id: crypto.randomUUID(), amount: 15029 })
  const [first, retry, next] = calls.filter(c => c.url === api + '/ecommerce/orders')
  const key = first.headers.get('idempotency-key')
  assert.match(key, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
  assert.equal(retry.headers.get('idempotency-key'), key)
  assert.notEqual(next.headers.get('idempotency-key'), key)
  assert.equal(JSON.parse(next.body).purchase_units.total_amount, 150.29)
})

test('only the BOG HTTPS checkout for this order is accepted', async () => {
  for (const href of [null, 'bad', url.replace('https:', 'http:'), url.replace('bog.ge', 'bog.ge.example.org'),
    url.replace('payment.', 'x:y@payment.'), url.replace(orderId, id), url + '&order_id=' + id]) {
    replies.push(auth, { id: orderId, _links: { redirect: { href } } })
    await assert.rejects(bog.checkout(offer), /invalid checkout/)
  }
  replies.push(auth, { ...hosted, id: 'bad' })
  await assert.rejects(bog.checkout(offer), /invalid checkout/)
})

test('callbacks verify the original bytes and expose only verified IDs', t => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
  const sign = text => crypto.sign('RSA-SHA256', Buffer.from(text), privateKey).toString('base64')
  const raw = JSON.stringify({ event: 'order_payment', body: { ...receipt(), label: 'გადახდა' } }, null, 2)
  const signature = sign(raw)
  // This ephemeral test key does not match the production key.
  assert.equal(bog.verifyCallback(raw, signature), null)
  for (const invalid of [null, '', 'abc', signature + '!', signature + signature]) {
    assert.equal(bog.verifyCallback(raw, invalid), null)
  }
  // Verify the pinned production key fingerprint, then sign and verify offline with a test pair.
  const verify = crypto.verify
  let fingerprint
  t.mock.method(crypto, 'verify', (algo, message, key, bytes) => {
    fingerprint = crypto.createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex')
    return verify(algo, message, publicKey, bytes)
  })
  assert.deepEqual(bog.verifyCallback(raw, signature), { orderId, externalId: id })
  assert.equal(fingerprint, '00ce06ee8db57a339d3ff889bf0d7648f542c66b45fa9954d75d3f5e500fa77d')
  assert.equal(bog.verifyCallback(JSON.stringify(JSON.parse(raw)), signature), null)
  assert.equal(bog.verifyCallback(raw.replace('completed', 'rejected'), signature), null)
  for (const text of ['broken JSON', raw.replace('order_payment', 'other'), raw.replace(id, 'missing')]) {
    assert.equal(bog.verifyCallback(text, sign(text)), null)
  }
  assert.equal(calls.length, 0)
})

test('authenticated receipts control payment state, including asynchronous refunds', async () => {
  for (const [key, state, transfer, refund] of [
    ['created', 'pending', null, null], ['processing', 'pending', 0, 0],
    ['auth_requested', 'pending', 0, 0], ['blocked', 'pending', 0, 0],
    ['partial_completed', 'pending', '0.40', 0], ['rejected', 'declined', '0.00', null],
    ['completed', 'approved', '1.00', 0], ['refund_requested', 'pending', 1, 0],
    ['refunded', 'refunded', '0.0', '1.0'], ['refunded_partially', 'partial', '0.35', '0.65'],
  ]) {
    replies.push(auth, receipt(key, { transfer_amount: transfer, refund_amount: refund }))
    assert.equal(await bog.details(order), state)
    const call = calls.at(-1)
    assert.equal(call.method, 'GET')
    assert.equal(call.url, api + '/receipt/' + orderId)
    assert.equal(call.headers.get('authorization'), 'Bearer fake-token')
    assert.equal(call.cache, 'no-store')
  }
  replies.push(auth, receipt('completed', { request_amount: '150.29', transfer_amount: 150.29 }))
  assert.equal(await bog.details({ ...order, amount: 15029 }), 'approved')
})

test('mismatched orders, amounts, currencies, statuses and captures never authorize access', async () => {
  for (const invalid of [
    { ...receipt(), order_id: id }, { ...receipt(), external_order_id: orderId },
    { ...receipt(), capture: 'manual' }, { ...receipt(), payment_detail: { code: '101' } },
    receipt('completed', { currency_code: 'USD' }), receipt('completed', { request_amount: 150 }),
    receipt('completed', { transfer_amount: '0.99' }), receipt('completed', { transfer_amount: null }),
    receipt('completed', { transfer_amount: '1.0001' }), receipt('completed', { transfer_amount: ['1'] }),
    receipt('completed', { refund_amount: '0.01' }), receipt('refunded', { refund_amount: '0.99' }),
    receipt('refunded_partially', { refund_amount: '1.00' }), receipt('rejected'), receipt('unknown'),
  ]) {
    replies.push(auth, invalid)
    await assert.rejects(bog.details(order), /BOG/)
  }
})

test('full refund rechecks the payment, uses a stable separate key, and awaits final callback', async () => {
  replies.push(auth, hosted, auth, receipt(), new Error('timeout'),
    auth, receipt(), { key: 'request_received' }, auth, receipt('refund_requested'),
    auth, receipt('refunded', { transfer_amount: 0, refund_amount: 1 }))
  await bog.checkout(offer)
  await assert.rejects(bog.refund(order), /request failed/)
  assert.equal(await bog.refund(order), undefined)
  await bog.refund(order)
  await bog.refund(order)
  const writes = calls.filter(c => c.url === api + '/payment/refund/' + orderId)
  assert.equal(writes.length, 2)
  assert.equal(writes[0].method, 'POST')
  assert.equal(writes[0].headers.get('authorization'), 'Bearer fake-token')
  assert.deepEqual(JSON.parse(writes[0].body), {})
  const key = writes[0].headers.get('idempotency-key')
  assert.ok(key)
  assert.equal(writes[1].headers.get('idempotency-key'), key)
  assert.notEqual(calls[1].headers.get('idempotency-key'), key)
})

test('no refund is sent against an unmatched, partially refunded or unfinished payment', async () => {
  for (const data of [
    receipt('processing'), receipt('refunded_partially', { refund_amount: '0.10' }),
    { ...receipt(), external_order_id: orderId }, receipt('completed', { transfer_amount: 0.99 }),
  ]) {
    replies.push(auth, data)
    await assert.rejects(bog.refund(order), /BOG/)
  }
  assert.ok(!calls.some(c => c.url.includes('/payment/refund/')))
  replies.push(auth, receipt(), { key: 'rejected' })
  await assert.rejects(bog.refund(order), /refund unconfirmed/)
})

test('HTTP errors, bad JSON and network errors exclude credentials and bank response content', async () => {
  for (const reply of [new Error('fake-secret'), new Response('fake-token', { status: 401 }),
    new Response('fake-secret'), { message: 'fake-secret' }]) {
    replies.push(reply)
    await assert.rejects(bog.checkout(offer), error =>
      /^BOG /.test(error.message) && !/fake-/.test(error.stack) && !error.cause)
  }
  assert.ok(calls.every(c => c.url === oauth))
})
