"""Provision the production service on a local TTY. Never print credential values."""
import getpass
import os
from pathlib import Path
import re
import sys
import tempfile
import warnings

def config(path):
    values = {}
    for line in path.read_text().splitlines():
        if line.strip() and not line.startswith('#') and '=' in line:
            key, val = line.split('=',1)
            values[key.strip()] = val.strip()
    return values

def checksum(value):
    # Detect keyboard errors when entering a value via a remote console.
    h=0
    for c in value:
        h=(h*31+ord(c)) % 1000000007
    return str(h)

def prompt(label,pattern):
    while True:
        raw=getpass.getpass('UNDA / '+label+' [hidden]> ')
        if not raw: sys.exit('Cancelled')
        value, sep, code=raw.partition(':')
        if re.fullmatch(pattern,value) and (not sep or checksum(value)==code):
            return value
        print('Invalid format or transfer check. Retry this field.',flush=True)

def main():
    if os.geteuid()!=0 or not sys.stdin.isatty(): sys.exit('Use a root terminal on the application host')
    warnings.simplefilter("error", getpass.GetPassWarning)
    os.umask(0o077)
    dest=Path('/etc/unda-accounts.env')
    original=config(Path('/srv/unda/app/.env.local'))
    if dest.exists(): sys.exit('Settings already provisioned. Refusing to replace.')
    values={k:original[k] for k in ('DATABASE_URL','BETTER_AUTH_SECRET')}
    if any(not v or v.strip('"\'')=='' for v in values.values()): sys.exit('Missing database or auth secret')
    values.update(BETTER_AUTH_URL='https://app.unda.pro',AUTH_EMAIL_MODE='resend',
        RESEND_FROM='"UNDA <noreply@auth.unda.pro>"',BILLING_MODE='flitt-sandbox',
        SOCIAL_PUBLISHING_ENABLED='false',SOCIAL_ANALYTICS_ENABLED='false')
    values['GOOGLE_CLIENT_ID']=prompt('Google client ID',r'[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com')
    values['GOOGLE_CLIENT_SECRET']=prompt('Google secret',r'GOCSPX-[A-Za-z0-9_-]{15,128}')
    values['RESEND_API_KEY']=prompt('Resend sending key',r're_[a-zA-Z0-9_-]{20,150}')
    with tempfile.NamedTemporaryFile(dir=dest.parent,mode='w',delete=False) as tmp:
        for key,val in values.items():
            tmp.write(key+'='+val+'\n')
    os.replace(tmp.name,dest)
    print('UNDA_ACCOUNTS_CONFIGURED')
if __name__=='__main__': main()
