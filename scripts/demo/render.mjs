import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const template = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
const hash = text => "'sha256-" + createHash('sha256').update(text).digest('base64') + "'"

function tracker(id) {
  return `'use strict';
const element = id => document.getElementById(id);
const title = element('choice'), text = element('state');
const accept = element('accept'), decline = element('decline');
const stop = element('stop'), sample = element('sample');
let state = 'off';
function gtag(){window.dataLayer.push(arguments)}
function disable(){
  window['ga-disable-${id}'] = true;
  state = 'off';
  for(const c of document.cookie.split(';')){
    const name = c.split('=')[0].trim();
    if(/^undademo[A-Za-z0-9_]*$/.test(name)) document.cookie = name + '=; Max-Age=0; Path=/; Secure; SameSite=Lax';
  }
  title.textContent = 'Analytics is off';
  text.textContent = 'You can keep exploring. Reload this page if you want to choose again.';
  accept.hidden = decline.hidden = stop.hidden = sample.hidden = true;
}
decline.onclick = disable;
stop.onclick = () => {
  disable();
  location.replace('https://demo.unda.pro/');
};
sample.onclick = () => {
  if(state !== 'active' || sample.disabled) return;
  sample.disabled = true;
  gtag('event', 'generate_lead', {send_to:'${id}', demo_only:true});
  text.textContent = 'Sample inquiry requested. No contact details were collected. No message was sent to a business.';
};
accept.onclick = () => {
  if(state !== 'off' || accept.hidden) return;
  if(location.origin !== 'https://demo.unda.pro'){
    text.textContent = 'Analytics is available only on the official demo domain.';
    return;
  }
  state = 'loading';
  accept.hidden = decline.hidden = true;
  stop.hidden = false;
  title.textContent = 'Loading Analytics';
  text.textContent = 'You can stop this test at any time.';
  window.dataLayer = [];
  window.gtag = gtag;
  gtag('consent', 'default', {analytics_storage:'granted', ad_storage:'denied', ad_user_data:'denied', ad_personalization:'denied'});
  gtag('js', new Date());
  const script = document.createElement('script');
  script.async = true;
  script.onerror = () => {
    disable();
    text.textContent = 'The Analytics tag could not be loaded. You can still explore this page.';
  };
  script.onload = () => {
    if(state !== 'loading') return;
    gtag('config', '${id}', {
      cookie_domain:'none', cookie_prefix:'undademo', cookie_expires:0,
      cookie_flags:'SameSite=Lax;Secure', allow_google_signals:false,
      allow_ad_personalization_signals:false, page_referrer:'',
      page_location:'https://demo.unda.pro/', send_page_view:false
    });
    gtag('event','page_view',{send_to:'${id}'});
    state = 'active';
    title.textContent = 'Analytics tag loaded';
    text.textContent = 'The page view was requested. You can send one test inquiry event to this demo property. No form or email is involved.';
    sample.hidden = false;
  };
  script.src = 'https://www.googletagmanager.com/gtag/js?id=${id}';
  document.head.appendChild(script);
};`
}

export function render(id) {
  const active = id !== undefined
  if(active && (typeof id !== 'string' || id.length !== 12 || !/^G-[A-Z0-9]{10}$/.test(id))) throw Error('Expected a GA4 measurement ID')
  const script = active ? tracker(id) : ''
  const policy = [
    "default-src 'none'", "form-action 'none'", "base-uri 'none'",
    "style-src " + hash(template.match(/<style>([\s\S]+?)<\/style>/)[1]),
    ...(active ? [
      "script-src " + hash(script) + " https://www.googletagmanager.com",
      "connect-src https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com",
      "img-src https://*.google-analytics.com https://www.googletagmanager.com"
    ] : [])
  ].join('; ')
  return template.replace('@@CSP@@', policy)
    .replace('@@HEADING@@', active ? 'Allow demo analytics?' : 'Analytics is off')
    .replace('@@MESSAGE@@', active
      ? 'Allow Google Analytics to measure this visit using session cookies and device information. The choice applies to this page load. You can stop at any time.'
      : 'This site is being prepared for a demonstration. No Analytics tag is installed yet. You can read how the connection works below.')
    .replace('@@CONTROLS@@', active ? '<div class="actions"><button id="accept">Allow analytics</button><button id="decline" class="secondary">Keep it off</button><button id="sample" hidden>Try sample inquiry</button><button id="stop" class="secondary" hidden>Stop analytics</button></div><noscript>JavaScript is off. Analytics will remain off.</noscript>' : '')
    .replace('@@SCRIPT@@', () => active ? '<script>' + script + '</script>' : '')
}

if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url){
  const [, , output, id] = process.argv
  if (!output || process.argv.length > 4) throw Error('Expected OUTPUT_PATH [MEASUREMENT_ID]')
  writeFileSync(output, render(id), {flag:'wx',mode:0o644})
}
