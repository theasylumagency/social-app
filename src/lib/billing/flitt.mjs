import {createHash, timingSafeEqual, createCipheriv, createDecipheriv, randomBytes, randomUUID} from 'node:crypto';
import { SUBSCRIPTION_PLANS } from '../../application/subscriptions/catalog.mjs';

// Server only. Keep old public-sandbox orders readable, never use its key for new checkouts.
export const origin = 'https://app.unda.pro';
const gateway = 'https://pay.flitt.com';
export const legacyId = '1549901';
export const links = {
  success: origin+'/payment/success', decline: origin+'/payment/decline',
  callback: origin+'/payment/callback', subscription: origin+'/payment/subscription',
  chargeback: origin+'/payment/chargeback'
};
export function merchantId() {
  const id=process.env.FLITT_TEST_ID||'';
  if(process.env.BILLING_MODE!=='flitt-sandbox'||!/^\d{5,12}$/.test(id)||id===legacyId||
    !/^[A-Za-z0-9_-]{16,128}$/.test(process.env.FLITT_TEST_KEY||'')) throw Error('sandbox configuration');
  return id;
}
function secret(id) {
  if(String(id)===legacyId)return 'test';
  if(String(id)!==merchantId())throw Error('merchant mismatch');
  return process.env.FLITT_TEST_KEY;
}
function tokenKey() {
  const key=Buffer.from(process.env.FLITT_VAULT_KEY||'','hex');
  if(key.length!==32)throw Error('vault configuration');
  return key;
}
// A token may only be used with its own merchant and original payment.
export function seal(id, token) {
  const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',tokenKey(),iv);
  cipher.setAAD(Buffer.from(merchantId()+'|'+id));
  return Buffer.concat([iv,cipher.update(token,'utf8'),cipher.final(),cipher.getAuthTag()]).toString('base64url');
}
function unseal(id, text) {
  const b=Buffer.from(text,'base64url'), cipher=createDecipheriv('aes-256-gcm',tokenKey(),b.subarray(0,12));
  cipher.setAAD(Buffer.from(merchantId()+'|'+id));
  cipher.setAuthTag(b.subarray(-16));
  return Buffer.concat([cipher.update(b.subarray(12,-16)),cipher.final()]).toString('utf8');
}
export function quote(plan, period) {
  if (!Object.hasOwn(SUBSCRIPTION_PLANS, plan) || !['month','year'].includes(period)) return null;
  const { name, brandLimit, monthlyPriceGel, annualPriceGel } = SUBSCRIPTION_PLANS[plan];
  const brands = brandLimit === 1 ? '1 ბრენდი' : brandLimit + ' ბრენდამდე';
  const price = period === 'month' ? monthlyPriceGel : annualPriceGel;
  return {plan,period,name,brands,price,amount:price*100};
}
export function sign(fields, id=legacyId) {
  const values = Object.keys(fields).sort()
    .filter(k => !['signature','response_signature_string'].includes(k) && fields[k] != null && fields[k] !== '')
    .map(k => fields[k]);
  return createHash('sha1').update([secret(id),...values].join('|')).digest('hex');
}
function validSignature(data,id) {
  return typeof data.signature === 'string' && /^[a-f0-9]{40}$/.test(data.signature)
    && timingSafeEqual(Buffer.from(data.signature),Buffer.from(sign(data,id)));
}
async function call(path, fields, id=merchantId()) {
  if (String(id)===legacyId && path!=='/api/status/order_id') throw Error('read only');
  const request = {...fields, merchant_id:Number(id)};
  const res = await fetch(gateway + path, {
    method:'POST', headers:{'content-type':'application/json',accept:'application/json'},
    redirect:'error', cache:'no-store', signal:AbortSignal.timeout(8000),
    body:JSON.stringify({request:{...request,signature:sign(request,id)}})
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
// Never pass checkout URLs to a customer without positive test evidence from
// Flitt's server. A portal switch to Live must close checkout even with the same ID.
function testResponse(data) {
  let detail;
  if(data.additional_info) {
    try {detail=JSON.parse(data.additional_info)} catch {return false}
  }
  if(detail?.is_test!==undefined)return detail.is_test===true;
  // Documented diagnostic included in test responses only. Never persist or log it.
  return typeof data.response_signature_string==='string' && data.response_signature_string.length>10;
}
export function signedEvent(data) {
  return data && String(data.merchant_id)===merchantId() &&
    Object.values(data).every(v=>v==null||['string','number','boolean'].includes(typeof v)) &&
    validSignature(data,merchantId());
}
export function verify(data,order) {
  const mid=String(order.merchant_id??legacyId);
  if(!validSignature(data,mid))throw Error('status signature');
  if(data.response_status!=='success'||data.order_id!==order.id||String(data.merchant_id)!==mid||
    String(data.amount)!==String(order.amount)||data.currency!=='GEL'||(order.pid&&String(data.payment_id)!==order.pid))
    throw Error('order mismatch');
  if(mid!==legacyId&&!testResponse(data))throw Error('test mode not confirmed');
  if(data.order_status==='approved'&&!data.payment_id)throw Error('missing payment id');
  if(data.order_status==='reversed' && Number(data.reversal_amount)!==order.amount)throw Error('refund mismatch');
  if(data.order_status==='approved'&&Number(data.reversal_amount||0)>0) {
    if(Number(data.reversal_amount)===order.amount)return 'reversed';
    throw Error('partial reversal');
  }
  return ['approved','declined','reversed','expired','processing','created'].includes(data.order_status)
    ? data.order_status : 'processing';
}
export async function details(order) {
  const data=await call('/api/status/order_id',{order_id:order.id,version:'1.0.1'},order.merchant_id??legacyId);
  const state=verify(data,order);
  const token=state==='approved'&&order.save_card&&order.merchant_id===merchantId()&&
    typeof data.rectoken==='string'&&data.rectoken.length>=10?seal(order.id,data.rectoken):null;
  return {state, token, pid:String(data.payment_id||'')};
}
export async function status(order){return (await details(order)).state}
export async function checkout(id,q,options={}) {
  const mid=merchantId();
  if(options.returnUrl&&options.returnUrl!==origin+'/payment/result?section=credits'&&!/^https:\/\/app\.unda\.pro\/payment\/check\/[a-f0-9-]{36}\?done=1$/.test(options.returnUrl))throw Error('return URL');
  const data=await call('/api/checkout/url',{
    order_id:id,order_desc:'UNDA Social / '+q.name+' / '+q.period+' / TEST',
    currency:'GEL',amount:q.amount,lang:'ka',lifetime:1800,delayed:'N',
    ...(options.save?{required_rectoken:'Y'}:{}),
    response_url:options.returnUrl??origin+'/payment/result',cancel_url:options.returnUrl??links.decline,
    server_callback_url:links.callback
  });
  if(data.signature&&!validSignature(data,mid))throw Error('checkout signature');
  const url=checkedUrl(data.checkout_url), pid=data.payment_id==null?'':String(data.payment_id);
  const initial=await details({id,amount:q.amount,merchant_id:mid,pid});
  if(initial.state!=='created')throw Error('unexpected initial state');
  return {url,pid:initial.pid||pid};
}
export async function testModeProbe(){
  // No payer, token or card. Even a production merchant cannot collect this order.
  await checkout('unda-check-'+randomUUID(),{amount:100,name:'test mode check',period:'check'});
}
export async function reverse(order) {
  const mid=merchantId();
  if(order.merchant_id!==mid)throw Error('merchant mismatch');
  const before=await status(order);
  if(before==='reversed')return true;
  if(before!=='approved')throw Error('not refundable');
  const rid='r-'+order.id;
  const d=await call('/api/reverse/order_id',{order_id:order.id,amount:order.amount,currency:'GEL',reverse_id:rid});
  if(!validSignature(d,mid)||String(d.merchant_id)!==mid||d.order_id!==order.id||
      (d.reverse_id&&d.reverse_id!==rid)||(d.currency&&d.currency!=='GEL')||
      !['approved','reversed','created','processing'].includes(d.reverse_status))throw Error('refund unconfirmed');
  return await status(order)==='reversed';
}
export async function recur(order,source,willSubmit=()=>{}) {
  const mid=merchantId();
  if(order.merchant_id!==mid||source.merchant_id!==mid||!source.token_box||!source.save_card||
    order.renewal_of!==source.id)throw Error('not authorized');
  await testModeProbe();
  if(await status(source)!=='approved')throw Error('inactive source');
  const rectoken=unseal(source.token_source||source.id,source.token_box);
  // A failed preflight has not sent a payment. After this boundary, poll only.
  willSubmit();
  const result=await call('/api/recurring',{
    order_id:order.id,order_desc:order.id.startsWith('unda-vc-')?'UNDA Social / visual credits / TEST refill':'UNDA Social / '+order.plan+' / '+order.period+' / TEST renewal',
    amount:order.amount,currency:'GEL',rectoken,
    server_callback_url:links.subscription,version:'1.0.1'
  });
  if(result.signature&&!validSignature(result,mid))throw Error('recurring signature');
  return details(order);
}
