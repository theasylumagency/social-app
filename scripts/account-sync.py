"""Run with the existing UNDA service identity. Do not copy secrets to disk or unit definitions."""
import os, pwd, re, subprocess, sys
from pathlib import Path

def main():
    owner = pwd.getpwnam('unda')
    if os.getuid() != owner.pw_uid:
        return 1
    pid = int(subprocess.check_output(['/usr/bin/systemctl', 'show', 'unda-accounts.service', '-p', 'MainPID', '--value'],timeout=5))
    if pid <= 1:
        return 1
    proc = Path('/proc') / str(pid)
    root = (proc / 'cwd').resolve(strict=True)
    if proc.stat().st_uid != owner.pw_uid or root.parent != Path('/srv/unda/releases') or not re.fullmatch('[a-f0-9]{12}', root.name):
        return 1
    allowed = {'BETTER_AUTH_URL','ZERNIO_API_KEY','ZERNIO_API_BASE_URL','DATABASE_URL','PGHOST','PGPORT','PGUSER',
               'PGDATABASE','PGPASSWORD','PGSSLMODE','PGSSLROOTCERT','PGSSLCERT','PGSSLKEY'}
    env = {}
    for item in (proc / 'environ').read_bytes().split(b'\0'):
        key, _, value = item.partition(b'=')
        if key.decode() in allowed:
            env[key.decode()] = value.decode()
    if env.get('BETTER_AUTH_URL','').rstrip('/') != 'https://app.unda.pro' or not env.get('DATABASE_URL') or not env.get('ZERNIO_API_KEY'):
        return 1
    env.update(USER='unda', LOGNAME='unda', HOME=owner.pw_dir, NODE_ENV='production',
               PATH='/usr/local/bin:/usr/bin:/bin', SOCIAL_PUBLISHING_ENABLED='false', LANG='C.UTF-8')
    if sys.argv[1:] == ['check']:
        print('ACCOUNT_ENV_OK')
        return 0
    if len(sys.argv)!=1:
        return 1
    script='scripts/account-webhooks.mts'
    if not (root/script).is_file() or (root/script).stat().st_uid != 0:
        return 1
    os.chdir(root)
    os.execvpe('node', ['node','--import','tsx',script], env)

if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception:
        print('ACCOUNT_SYNC_UNAVAILABLE')
        sys.exit(1)
