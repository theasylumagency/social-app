"""Restrict every existing application route by default, independently of client address."""
import re

def need(ok, message):
    if not ok:
        raise RuntimeError(message)

def candidate(private, clean):
    need(private.count('if ($unda_launch_block) { return 418; }') == 1, 'original gate required')
    original = clean(private)
    need('auth_request' not in original and 'unda_beta' not in original and '/beta/' not in original, 'already protected')
    anchor = '    ssl_certificate /etc/letsencrypt/live/app.unda.pro/fullchain.pem;'
    marker = '    location ~ ^/(?:$|(?:login|'
    need(original.count(marker) == original.count(anchor) == 1, 'unexpected vhost')
    block = original.split(marker)[1].split('\n',1)[1].split('\n    }',1)[0]
    upstream = 'proxy_pass http://127.0.0.1:3000;'
    need(block.count(upstream)==1 and 'limit_req zone=unda_general ' in block and
         'limit_req zone=unda_form ' in block and 'proxy_set_header Host app.unda.pro;' in block and
         'proxy_set_header X-Forwarded-Proto https;' in block and
         all(re.fullmatch(r'(?:limit_req|proxy_(?:set_header|http_version|pass|redirect|buffer_size|buffers|read_timeout|connect_timeout|busy_buffers_size|send_timeout)) [^{};]+;',s.strip())
             for s in block.splitlines() if s.strip() and not s.strip().startswith('#')), 'unrecognized backend')
    need('location = /api/meta/callback {' in original and 'location = /api/webhooks/zernio {' in original,'providers')
    for pathname in ('/api/meta/callback','/api/webhooks/zernio'):
        key = '    location = '+pathname+' {'
        need(original.count(key) == 1, 'provider layout')
        original = original.replace(key,key+'\n        auth_request off;')
    # Only exact public locations bypass the member check. Better Auth applies its own
    # verified-user policy to email, OAuth and recovery. No request body goes to auth_request.
    head = '''    # BEGIN UNDA BETA
    auth_request /__unda_beta_check;
    error_page 401 = @unda_beta_denied;
    location @unda_beta_denied {
        auth_request off;
        if ($request_method !~ ^(GET|HEAD)$) { return 401; }
        if ($uri ~ ^/api/) { return 401; }
        return 302 /;
    }
    location = /__unda_beta_check {
        internal;
        auth_request off;
        access_log off;
        error_log /dev/null crit;
        proxy_pass_request_headers off;
        proxy_pass_request_body off;
        proxy_set_header Content-Length "";
        proxy_set_header Host app.unda.pro;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Cookie $http_cookie;
        proxy_set_header Connection "";
        proxy_pass http://127.0.0.1:3000/api/beta/member;
    }
    location = /register { return 302 /; }
    location = /register/ { return 302 /; }
    location = /api/auth/sign-up/email { return 403; }
'''
    def allow(loc, methods, home=False, small=False):
        body=block.replace(upstream,upstream[:-1]+'/beta/home;') if home else block
        return ('    location '+loc+' {\n        auth_request off;\n        access_log off;\n'
                '        error_log /dev/null crit;\n        limit_except '+methods+' { deny all; }\n'
                + ('        client_max_body_size 2k;\n' if small else '')+body+'\n    }\n')
    head+=allow('= /','GET',home=True)
    head+=allow(r'~ ^/(?:login|forgot-password|reset-password|terms|privacy|refunds|favicon\.ico|account-mark\.svg|unda-analytics\.js)/?$','GET')
    head+=allow(r'~ ^/_next/static/','GET')
    head+=allow(r'~ ^/api/auth/(?:sign-in/(?:email|social)|request-password-reset|reset-password|sign-out)$','POST')
    head+=allow(r'~ ^/api/auth/(?:callback/(?:google|github)|get-session|reset-password/[A-Za-z0-9._-]+)$','GET')
    head+=allow(r'~ ^/(?:payment/(?:callback|subscription|chargeback)|api/billing/bog/callback)$','POST')
    head+=allow('= /api/meta/review','GET POST',small=True)
    head+=allow('= /beta/login','GET POST',small=True)
    head+=allow('= /beta/logout','POST',small=True)
    head+='    # END UNDA BETA\n'
    rate='    ~^POST:/api/meta/trial$ $binary_remote_addr;'
    need(original.count(rate)==1, 'form limiter')
    changed=original.replace(rate,rate+'\n    ~^POST:/(?:beta/login|api/meta/review)$ $binary_remote_addr;')
    changed=changed.replace(anchor,head+anchor)
    # Existing metadata and static assets can be served to guests.
    for loc in ('^~ /assets/', '= /unda-analytics.js', '= /favicon.ico', '= /account-mark.svg', '= /terms', '= /privacy', '= /refunds', '^~ /_next/static/'):
        token='    location '+loc+' {'
        if token in changed:
            changed=changed.replace(token,token+' auth_request off; ')
    need('unda_launch_' not in changed and 'PRIVATE MAP' not in changed and
         changed.count('auth_request /__unda_beta_check;')==1,'beta policy')
    return changed
