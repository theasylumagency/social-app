"""Install a separate read-only key. Only safe schema and coverage diagnostics reach the console."""
import datetime as dt
import fcntl
import getpass
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import warnings

class Direct(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None

def get_data(path, params):
    url = "https://zernio.com/api/v1/" + path + "?" + urllib.parse.urlencode(params)
    request = urllib.request.Request(url, headers={"Authorization": "Bearer " + key, "Accept": "application/json"})
    try:
        with urllib.request.build_opener(Direct).open(request, timeout=12) as response:
            return json.loads(response.read(1000000))
    except urllib.error.HTTPError as error:
        sys.exit("Analytics read failed: HTTP %d" % error.code)
    except Exception:
        sys.exit("Analytics unavailable")

if os.geteuid() or not sys.stdin.isatty() or os.uname().nodename != 'unda-prod-01':
    sys.exit("Use sudo on the UNDA console")
warnings.simplefilter("error", getpass.GetPassWarning)
os.umask(0o077)
loc = Path("/etc/unda-accounts.env")
if loc.is_symlink() or loc.stat().st_uid or stat.S_IMODE(loc.stat().st_mode) != 0o600:
    sys.exit("Unexpected environment")
text = loc.read_text()
if 'BETTER_AUTH_URL=https://app.unda.pro' not in text:
    sys.exit("Wrong app")
print("Active release", subprocess.check_output(["systemctl","show","-p","WorkingDirectory","--value","unda-accounts"],text=True).strip())
query = """SELECT b.provider_account_ref FROM social_provider_account_bindings b JOIN
 social_provider_profiles p USING (brand_id,provider,provider_profile_ref)
 WHERE b.provider='zernio' AND p.status='active' AND b.binding_status='active'
 AND b.connection_status='connected' AND b.can_fetch_analytics
 ORDER BY b.connected_at LIMIT 1"""
account = subprocess.check_output(["sudo","-Hu","unda","psql","-XAt","-d","unda","-c",query],text=True).strip()
if not re.fullmatch("[a-zA-Z0-9_-]{10,96}",account):
    sys.exit("No active analytics account")
existing = re.search("^ZERNIO_ANALYTICS_KEY=([a-zA-Z0-9_.-]+)$", text, re.M)
if existing:
    key = existing[1]
else:
    while True:
        line = getpass.getpass("Analytics read key + checksum (hidden)> ")
        if not line:
            sys.exit("Cancelled")
        key, _, code = line.partition(":")
        checksum = 0
        for char in key:
            checksum = (checksum * 31 + ord(char)) % 1000000007
        if re.fullmatch(r"[A-Za-z0-9_.-]{20,280}",key) and code == str(checksum):
            break
        print("Check transfer and retry")
today = dt.datetime.now(dt.timezone.utc).date()
params = dict(accountId=account, fromDate=str(today-dt.timedelta(days=61)), toDate=str(today-dt.timedelta(days=1)), granularity="day", attribution="received",limit=100)
response = get_data("metrics/accounts", params)
rows = response.get("data")
if not isinstance(rows,list) or any(r.get('accountId') != account for r in rows):
    sys.exit("Unexpected analytics response")
print("Verified analytics. Days:",len(rows))
if rows:
    metrics = rows[0]['metrics']
    print('Measures:',','.join(k for k in metrics if re.fullmatch('[a-zA-Z0-9_]{1,32}',k)))
    print("Reported days", {k:sum(r['metrics'].get(k) is not None for r in rows) for k in ('views','likes','followers','postCount')})
if not existing:
    with open("/run/lock/unda-public.lock","a") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX | fcntl.LOCK_NB)
        if text != loc.read_text() or "ZERNIO_ANALYTICS_KEY=" in text:
            sys.exit("Settings changed, no write")
        backup = tempfile.mkdtemp(prefix="unda-metrics.",dir="/var/backups")
        shutil.copy2(loc,backup+"/previous.env")
        with tempfile.NamedTemporaryFile(mode="w",dir=loc.parent,delete=False) as dst:
            dst.write(text.rstrip("\n")+"\nZERNIO_ANALYTICS_KEY="+key+"\n")
            dst.flush()
            os.fsync(dst.fileno())
        os.replace(dst.name,loc)
        print("Saved. Checkpoint",backup)
print("UNDA_ANALYTICS_OK")
