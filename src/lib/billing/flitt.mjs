import {createHash, timingSafeEqual} from 'node:crypto';

// Public Flitt test merchant. This service cannot be configured for live payments.
export const origin = 'https://app.unda.pro';
const gateway = 'https://pay.flitt.com';
const merchant = 1549901;
const plans = {
  solo: ['Single', '1 ბრენდი', 249, 2490],
  studio: ['Manager', '3 ბრენდამდე', 599, 5990],
  agency: ['Agency', '10 ბრენდამდე', 1590, 15900]
};
export function quote(plan, period) {
  if (!Object.hasOwn(plans, plan) || !['month','year'].includes(period)) return null;
  const [name, brands, monthly, annual] = plans[plan];
  const price = period === 'month' ? monthly : annual;
  return {plan,period,name,brands,price,amount:price*100};
}
export function sign(fields) {
  const values = Object.keys(fields).sort()
    .filter(k => !['signature','response_signature_string'].includes(k) && fields[k] != null && fields[k] !== '')
    .map(k => fields[k]);
  return createHash('sha1').update(['test',...values].join('|')).digest('hex');
}
function validSignature(data) {
  return typeof data.signature === 'string' && /^[a-f0-9]{40}$/.test(data.signature)
    && timingSafeEqual(Buffer.from(data.signature),Buffer.from(sign(data)));
}
async function call(path, fields) {
  const request = {...fields, merchant_id:merchant};
  const res = await fetch(gateway + path, {
    method:'POST', headers:{'content-type':'application/json',accept:'application/json'},
    redirect:'error', signal:AbortSignal.timeout(9500),
    body:JSON.stringify({request:{...request,signature:sign(request)}})
  });
  if (!res.ok) throw Error('gateway HTTP ' + res.status);
  const {response} = await res.json();
  if (response?.response_status !== 'success') {
    const code=Number(response?.error_code);
    throw Error('gateway error ' + (Number.isInteger(code) ? code : 'unknown'));
  }
  return response;
}
export function checkedUrl(raw) {
  const url = new URL(raw);
  if (url.origin !== gateway || url.username || url.password || !url.pathname.startsWith('/merchants/') ||
      !url.searchParams.get('token')) throw Error('invalid checkout URL');
  return url.href;
}
export async function checkout(id,q) {
  const data = await call('/api/checkout/url', {
    order_id:id, order_desc:'UNDA Social / ' + q.name + ' / ' + q.period + ' / TEST',
    currency:'GEL',amount:q.amount,lang:'ka',lifetime:1800,
    response_url: origin + '/sandbox/return',
    cancel_url: origin + '/sandbox/return',
    server_callback_url:origin + '/sandbox/notify/' + id
  });
  if (data.signature && !validSignature(data)) throw Error('checkout signature');
  return {url:checkedUrl(data.checkout_url),pid:data.payment_id == null ? '' : String(data.payment_id)};
}
export function verify(data, order) {
  if (!validSignature(data)) throw Error('status signature');
  if (data.response_status!=='success' || data.order_id !== order.id ||
      String(data.merchant_id) !== String(merchant) || String(data.amount) !== String(order.amount) ||
      data.currency !== 'GEL' || (order.pid && String(data.payment_id)!==order.pid)) {
    throw Error('order mismatch');
  }
  if (data.order_status === 'approved' && !data.payment_id) throw Error('missing payment id');
  return ['approved','declined','reversed','expired','processing','created'].includes(data.order_status)
    ? data.order_status : 'processing';
}
export async function status(order) {
  return verify(await call('/api/status/order_id',{order_id:order.id,version:'1.0.1'}),order);
}
