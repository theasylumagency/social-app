"""Configure UNDA social connections on the host without exposing credentials."""
from pathlib import Path
import base64, getpass, os, re, stat, sys, tempfile, warnings, json
import urllib.request
import shutil

if os.geteuid() or not sys.stdin.isatty():
    sys.exit('Use a root terminal on the UNDA host')
warnings.simplefilter("error", getpass.GetPassWarning)
os.umask(0o077)
path=Path('/etc/unda-accounts.env')
if path.is_symlink() or path.stat().st_uid or stat.S_IMODE(path.stat().st_mode)!=0o600:
    sys.exit('Verify environment permissions')
original=path.read_text()
if 'BILLING_MODE=flitt-sandbox' not in original or 'BETTER_AUTH_URL=https://app.unda.pro' not in original:
    sys.exit('Wrong environment')
if re.search(r'^(ZERNIO_API_KEY|SOCIAL_CONNECTION_CONTEXT_KEY)=.',original,re.M):
    sys.exit('Existing connection settings preserved')
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args):
        return None
while True:
    raw=getpass.getpass('UNDA / Zernio [hidden]> ')
    if not raw: sys.exit('Cancelled')
    key,sep,code=raw.partition(':')
    checksum=0
    for char in key: checksum=(31*checksum+ord(char))%1000000007
    if not re.fullmatch(r'[A-Za-z0-9_.-]{20,280}',key) or (sep and code!=str(checksum)):
        print('Check transfer and retry')
        continue
    req=urllib.request.Request('https://zernio.com/api/v1/profiles',headers={'Authorization':'Bearer '+key,'Accept':'application/json'})
    try:
        with urllib.request.build_opener(NoRedirect).open(req,timeout=12) as r:
            if not isinstance(json.load(r).get('profiles'),list):
                sys.exit('Invalid provider response')
    except Exception as err:
        sys.exit('Provider check failed: '+str(getattr(err,'code','network')))
    break
values={'ZERNIO_API_KEY':key,'SOCIAL_CONNECTION_CONTEXT_KEY':base64.b64encode(os.urandom(32)).decode(),
        'SOCIAL_PUBLISHING_ENABLED':'false','SOCIAL_ANALYTICS_ENABLED':'false'}
lines=[line for line in original.splitlines() if line.split('=',1)[0] not in values]
lines.extend(k+'='+v for k,v in values.items())
with tempfile.NamedTemporaryFile(mode='w',dir=path.parent,delete=False) as f:
    f.write('\n'.join(lines)+'\n')
    f.flush()
    os.fsync(f.fileno())
backup=tempfile.mkdtemp(prefix='unda-social.',dir='/var/backups')
shutil.copy2(path,backup+'/previous.env')
os.replace(f.name,path)
print('UNDA_ZERNIO_AUTH_OK',backup)
