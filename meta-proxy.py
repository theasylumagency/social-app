"""Two exact private endpoints on the existing UNDA origin. No gate exceptions."""
from pathlib import Path
import re

webhook = '    location = /api/webhooks/zernio {'
pay = '    ~^POST:/sandbox/pay$ $binary_remote_addr;'
rate = '    ~^POST:/api/meta/trial$ $binary_remote_addr;'

def need(value, message):
    if not value:
        raise RuntimeError(message)

def proxy(old):
    need(old.count(webhook)==1 and old.count(pay)==1 and '/api/meta/' not in old,'unknown proxy layout')
    need(old.count('# BEGIN UNDA PRIVATE RULE')==1 and 'if ($unda_launch_block) { return 418; }' in old,'private launch required')
    need('server_name app.unda.pro;' in old and old.count('access_log off;')>=2 and 'error_log /dev/null crit;' in old,'verify logging')
    marker = '    location ~ ^/(?:$|(?:login|'
    need(old.count(marker)==1,'main route')
    body = old.split(marker,1)[1].split('\n',1)[1].split('\n    }',1)[0]
    need('proxy_pass http://127.0.0.1:3000;' in body and 'limit_req zone=unda_general ' in body and 'limit_req zone=unda_form ' in body and
         'proxy_set_header Host app.unda.pro;' in body and 'proxy_set_header X-Forwarded-Proto https;' in body and
         all(re.fullmatch(r'(?:limit_req|proxy_(?:set_header|http_version|pass|redirect|buffer_size|buffers|read_timeout|connect_timeout|send_timeout|busy_buffers_size|buffering)) [^{};]+;',s.strip())
             for s in body.splitlines() if s.strip() and not s.strip().startswith('#')),'check main proxy policy')
    block=''
    for path,methods in [('trial','GET POST'),('callback','GET')]:
        block+='    location = /api/meta/'+path+' {\n        limit_except '+methods+' { deny all; }\n'
        block+='        access_log off;\n        error_log /dev/null crit;\n        client_max_body_size 2k;\n'
        block+=body+'\n    }\n'
    new=old.replace(pay,pay+'\n'+rate).replace(webhook,block+webhook)
    need(new.replace(block,'').replace('\n'+rate,'')==old,'unplanned proxy edit')
    return new

def check():
    fn=Path('/etc/nginx/sites-enabled/unda-sandbox')
    need(fn.is_file() and not fn.is_symlink() and fn.stat().st_uid==0,'proxy file')
    proxy(fn.read_text())
