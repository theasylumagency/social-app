"""Local direct and TLS probes. Never follow the Facebook link or send a post."""
from urllib.parse import urlencode, urlparse, parse_qs
import re, html

def probes(run, need, out, credential, direct=False):
    host='https://app.unda.pro'
    def request(path, expected, data=None, cookie='', origin=host):
        cfg=['header = "Host: app.unda.pro"','header = "X-Forwarded-Proto: https"']
        if data is not None:
            cfg+=['header = "Origin: '+origin+'"','data = "'+urlencode(data)+'"']
        if cookie:
            need(re.fullmatch(r'__Host-unda-review=[a-zA-Z0-9_-]{43}(?:; __Host-unda-fb-route=review)?',cookie),'invalid session')
            cfg.append('header = "Cookie: '+cookie+'"')
        url=('http://127.0.0.1:3000' if direct else host)+path
        result=run('curl','-q','--noproxy','*','--http1.1','--resolve','app.unda.pro:443:127.0.0.1',
                   '--interface','127.0.0.2','-sS','--max-time','12','-i','-K','-',url,
                   data=('\n'.join(cfg)+'\n').encode())
        head,_,body=result.partition(b'\r\n\r\n')
        status=int(head.split()[1])
        need(status in expected,'beta response '+path.split('?')[0]+' '+str(status))
        headers={'set-cookie': []}
        for line in head.split(b'\r\n')[1:]:
            key,_,value=line.partition(b':')
            name=key.lower().decode()
            if name=='set-cookie':
                headers[name].append(value.strip().decode())
            else:
                headers[name]=value.strip().decode()
        return headers,body.decode(errors='ignore')
    def take_cookie(headers,name):
        matches=[line for line in headers['set-cookie'] if line.startswith(name+'=')]
        need(len(matches)==1,'missing or duplicate cookie '+name)
        value,*parts=matches[0].split(';')
        flags={p.strip().lower() for p in parts}
        need({'samesite=lax','httponly','secure','path=/'} <= flags and
             not any(p.startswith('domain=') for p in flags),'cookie flags '+name)
        return value
    page=request('/beta/home' if direct else '/',[200])[1]
    need('2027-01-15' in page and 'href="/login"' in page,'guest home')
    login=request('/login',[200])[1]
    need('/beta/login' in login and 'href="/register' not in login,'member login')
    if direct:
        request('/api/beta/member',[401])
    else:
        for path in ('/register','/research','/cabinet','/admin','/sandbox'):
            headers,_=request(path,[302])
            need(headers.get('location') in (host+'/','/'),'redirect destination')
        request('/api/auth/sign-up/email',[403],{})
        request('/api/auth/get-session',[200])
        request('/api/visuals/generate',[404],{})
        request('/cabinet/brand?visual=generate',[401,403],{})
        request('/sandbox/manage?section=credits',[401,403],{})
        request('/api/meta/trial',[401,403])
        request('/api/beta/member',[404])
        for path in ('/api/webhooks/zernio','/api/billing/bog/callback'):
            request(path,[400,401,403,422],{})
        for path in ('/privacy','/terms','/refunds','/account-mark.svg'):
            request(path,[200])
        style=re.search(r'href="(/_next/static/[a-zA-Z0-9./_-]+\.css)',page)
        need(style and 'css' in request(style[1],[200])[0].get('content-type',''),'guest stylesheet')
        out('BETA_GUEST_OK registration blocked, private pages, callbacks, assets')
    need('Meta reviewer sign in' in request('/beta/login',[200])[1],'review form')
    request('/api/meta/review',[404])
    request('/beta/login',[403],{},origin='https://example.invalid')
    request('/beta/login',[401],{'username':'meta-review','password':'bad'})
    h,_=request('/beta/login',[303],{'username':'meta-review','password':credential})
    need(h['location']==host+'/api/meta/review','review redirect')
    cookie=take_cookie(h,'__Host-unda-review')
    try:
        review=request('/api/meta/review',[200],cookie=cookie)[1]
        need('<html lang="en">' in review and 'Connect Facebook Page' in review and
             'action="/beta/logout"' in review and '/cabinet' not in review,'isolated reviewer access')
        csrf=re.search(r'<input type="hidden" name="csrf" value="([^"]+)">',review)
        need(csrf,'review CSRF form')
        if direct:
            request('/api/beta/member',[401],cookie=cookie)
        else:
            for path in ('/cabinet','/admin'):
                request(path,[302],cookie=cookie)
            request('/cabinet/brand?visual=generate',[401,403],{},cookie)
            request('/sandbox/manage?section=credits',[401,403],{},cookie)
        request('/api/meta/trial',[401,403],cookie=cookie)
        for tab in ('posts','results'):
            body=request('/api/meta/review?tab='+tab,[200],cookie=cookie)[1]
            need('<html lang="en">' in body and 'value="publish"' not in body,'review '+tab)
        h,doc=request('/api/meta/review',[200],{'action':'start','csrf':html.unescape(csrf[1])},cookie)
        route=take_cookie(h,'__Host-unda-fb-route')
        need(route=='__Host-unda-fb-route=review','review callback routing')
        href=re.search(r'href="(https://www\.facebook\.com/v[1-9]\d*\.0/dialog/oauth\?[^"]+)"',doc)
        need(href and 'Continue to Facebook' in doc,'review Facebook login')
        query=parse_qs(urlparse(html.unescape(href[1])).query,keep_blank_values=True)
        need(set(query)=={'client_id','config_id','state','redirect_uri','response_type'} and
             query['config_id']==['1493160016340974'] and query['response_type']==['code'] and
             query['redirect_uri']==[host+'/api/meta/callback'] and len(query['state'])==1 and
             re.fullmatch(r'fb_[a-zA-Z0-9_-]{40}',query['state'][0]),'review OAuth parameters')
        callback='/api/meta/callback?'+urlencode({'state':query['state'][0],'error':'access_denied'})
        for result in ('cancelled','expired'):
            h,_=request(callback,[303],cookie=cookie+'; '+route)
            need(h.get('location')==host+'/api/meta/review?notice='+result,'review callback '+result)
    finally:
        request('/beta/logout',[303],{},cookie)
    request('/api/meta/review',[404],cookie=cookie)
    out('FACEBOOK_REVIEW_OK', 'local' if direct else 'HTTPS', 'sign in, isolation, CSRF form, consent start, cancellation, replay, logout')
