"""Add a public Facebook domain verification tag to only the unda.pro home page."""
from pathlib import Path
import fcntl
import os
import re
import socket
import stat
import subprocess
import sys
import tempfile


def need(ok, why):
    if not ok:
        raise RuntimeError(why)


def insert(old, tag):
    need(re.fullmatch(r"[a-z0-9]{16,64}", tag), 'invalid verification code')
    need(len(re.findall(rb'<head(?:\s[^>]*)?>', old, re.I)) == 1 and old.lower().count(b'</head>') == 1, 'home markup')
    line = b'<meta name="facebook-domain-verification" content="' + tag.encode('ascii') + b'" />'
    if b'facebook-domain-verification' in old.lower():
        need(line in old, 'another verification already present')
        return old
    at = old.lower().index(b'</head>')
    return old[:at] + line + b'\n' + old[at:]


def probe():
    return subprocess.check_output(['/usr/bin/curl', '-q', '--noproxy', '*', '--resolve', 'unda.pro:443:127.0.0.1',
        '--max-time', '10', '-fsS', 'https://unda.pro/'], timeout=15)


def replace(page, before, after):
    st = page.stat()
    with tempfile.NamedTemporaryFile(dir=page.parent, prefix='.verify-', delete=False) as stream:
        tmp = Path(stream.name)
        stream.write(after)
        stream.flush()
        os.fsync(stream.fileno())
    try:
        os.chown(tmp, st.st_uid, st.st_gid)
        os.chmod(tmp, stat.S_IMODE(st.st_mode))
        need(page.read_bytes() == before, 'concurrent site edit')
        os.replace(tmp, page)
    finally:
        tmp.unlink(missing_ok=True)


def run():
    os.umask(0o077)
    need(os.geteuid() == 0 and os.environ.get('SUDO_USER') == 'ubuntu' and
         socket.gethostname().split('.')[0] == 'unda-prod-01', 'server only')
    with open('/run/lock/unda-public.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        conf = Path('/etc/nginx/sites-enabled/unda-public')
        need(conf.resolve()==conf and conf.stat().st_uid==0, 'site config')
        roots = re.findall(r'(?m)^[ \t]*root (/var/www/unda-public/cabinet-[a-f0-9]{12});[ \t]*$', conf.read_text())
        need(len(roots)==1, 'static directory')
        page = Path(roots[0])/'index.html'
        need(page.resolve()==page and page.is_file() and page.stat().st_nlink==1 and page.parent.stat().st_uid==0
             and not any(os.path.lexists(str(page)+s) for s in ('.gz','.br')), 'unexpected page')
        old = page.read_bytes()
        need(probe()==old, 'home mismatch')
        need(len(sys.argv)==2, 'expected public domain code')
        new = insert(old,sys.argv[1])
        if old != new:
            backup = Path(tempfile.mkdtemp(prefix='unda-domain-',dir='/var/backups'))
            (backup/'index.html').write_bytes(old)
            (backup/'path').write_text(str(page))
            print("DOMAIN_BACKUP", backup, flush=True)
            replace(page, old, new)
            try:
                need(probe()==new, 'HTTPS verification')
            except BaseException:
                replace(page,new,old)
                need(probe()==old, 'recovery check')
                raise
        print('UNDA_DOMAIN_META_HTTPS_OK')


if __name__=='__main__':
    try:
        run()
    except Exception as e:
        print('DOMAIN_STOP',str(e) if type(e) is RuntimeError else type(e).__name__)
        sys.exit(1)
