"""sudo python3 -I scripts/meta-env.py [check|set|verify] on unda-prod-01.

Only set writes, once, with both prompts on the local terminal. Nothing is
activated here. Verification checks file format and scope, not Meta's API.
"""
import base64
import getpass
import hmac
import ipaddress
import json
import os
from pathlib import Path
import pwd
import re
import resource
import socket
import stat
import subprocess
import sys
import warnings

SCRIPT = Path(__file__).absolute()
DEST = Path('/etc/unda/meta-trial.env')
SITE = Path('/etc/nginx/sites-enabled/unda-sandbox')
ORIGIN = 'https://app.unda.pro'
KEYS = ('META_TRIAL_ENABLED', 'META_APP_SECRET', 'META_TRIAL_KEY',
        'META_TRIAL_OWNER_ID', 'META_TRIAL_BRAND_ID', 'META_TRIAL_PAGE_ID')
SECRET = re.compile('[0-9a-fA-F]{32}')
ID = re.compile('[a-zA-Z0-9_:.-]{1,160}')
PAGE = re.compile('[1-9][0-9]{0,31}')

SQL = b"""
BEGIN READ ONLY;
SET LOCAL statement_timeout='5s';
WITH active AS (
  SELECT a.brand_id, a.channel, a.native_account_ref, a.display_name
  FROM social_publishing_accounts a
  JOIN social_provider_account_bindings b ON b.publishing_account_id=a.id
    AND b.brand_id=a.brand_id AND b.channel=a.channel
  JOIN social_provider_profiles p ON p.provider=b.provider AND p.brand_id=b.brand_id
    AND p.provider_profile_ref=b.provider_profile_ref AND p.status='active'
  WHERE b.provider='zernio' AND b.binding_status='active' AND b.connection_status='connected'
)
SELECT json_build_array(u.id,b.id,f.native_account_ref,u.email)
FROM brands b JOIN brand_profiles bp ON bp.brand_id=b.id
JOIN workspaces w ON w.id=b.workspace_id JOIN auth_user u ON u.id=w.owner_user_id
JOIN active f ON f.brand_id=b.id AND f.channel='facebook'
WHERE u."emailVerified" AND NOT bp.archived AND lower(trim(bp.name))='unda'
  AND lower(trim(f.display_name))='unda'
  AND EXISTS (SELECT 1 FROM active l WHERE l.brand_id=b.id AND l.channel='linkedin')
  AND EXISTS (SELECT 1 FROM sandbox_checkouts c WHERE c.workspace_id=w.id
    AND c.merchant_id='pilot' AND c.state='approved' AND c.cycle_start<=now()
    AND c.cycle_end>now() AND c.demo_expired_at IS NULL AND c.demo_refund_at IS NULL
    AND c.refund_requested_at IS NULL)
LIMIT 2;
COMMIT;
"""


def require(condition):
    if not condition:
        raise RuntimeError()


def run(*args, data=b''):
    result = subprocess.run(args, input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                            cwd='/', env={'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8'}, timeout=12)
    require(result.returncode == 0)
    return result.stdout


def git(*args):
    return run('/usr/bin/sudo', '-nHu', 'ubuntu', '/usr/bin/env', '-i', 'PATH=/usr/bin:/bin',
               'GIT_NO_REPLACE_OBJECTS=1', 'GIT_OPTIONAL_LOCKS=0', '/usr/bin/git', '-C', SCRIPT.parents[1], *args)


def private_gate(head):
    info = SITE.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022)
    conf = SITE.read_text()
    for marker in ('# BEGIN UNDA PRIVATE MAP', '# BEGIN UNDA PRIVATE RULE',
                   'if ($unda_launch_block) { return 418; }', 'error_page 418 =503 /__unda_launch_page.html;'):
        require(conf.count(marker) == 1)
    geo = re.search(r'geo \$remote_addr \$unda_launch_allowed \{\s*default 0;\s*127\.0\.0\.1 1;'
                    r'\s*::1 1;\s*([0-9a-fA-F.:]+) 1;\s*\}', conf)
    require(geo and ipaddress.ip_address(geo[1]).is_global)
    guest = run('/usr/bin/curl', '-q', '--noproxy', '*', '--resolve', 'app.unda.pro:443:127.0.0.1',
                '--interface', '127.0.0.2', '-s', '--max-time', '6', '-w', '%{http_code}',
                '-H', 'X-Forwarded-For: 127.0.0.1', ORIGIN + '/api/meta/callback')
    require(guest == git('cat-file', 'blob', head + ':scripts/gate/soon.html') + b'503')


def checked_scope(creating):
    require(sys.flags.isolated and os.geteuid() == os.getegid() == 0 and os.environ.get('SUDO_USER') == 'ubuntu')
    require(socket.gethostname().split('.')[0] == 'unda-prod-01' and SCRIPT.resolve(strict=True) == SCRIPT)
    head = git('rev-parse', '--verify', 'HEAD').decode().strip()
    require(re.fullmatch('[0-9a-f]{40}', head))
    require(git('cat-file', 'blob', head + ':scripts/meta-env.py') == SCRIPT.read_bytes())
    private_gate(head)
    pid = int(run('/usr/bin/systemctl', 'show', 'unda-accounts.service', '-p', 'MainPID', '--value'))
    proc = Path('/proc') / str(pid)
    require(pid > 1 and proc.stat().st_uid == pwd.getpwnam('unda').pw_uid)
    require(re.fullmatch('/srv/unda/releases/[0-9a-f]{12}', str((proc / 'cwd').resolve(strict=True))))
    allowed = ('BILLING_MODE', 'BETTER_AUTH_URL', 'SOCIAL_PUBLISHING_ENABLED', 'UNDA_VISUAL_PILOT_EMAILS', 'UNDA_ADMIN_EMAILS')
    env = {}
    for line in (proc / 'environ').read_bytes().split(b'\0'):
        key, _, value = line.partition(b'=')
        name = key.decode()
        if name in allowed:
            env[name] = value.decode()
        if creating:
            require(name not in KEYS)
    require(env['BETTER_AUTH_URL'].rstrip('/') == ORIGIN and env['BILLING_MODE'] == 'flitt-sandbox')
    require(env.get('SOCIAL_PUBLISHING_ENABLED', 'false') == 'false')
    pilots = {v.strip().lower() for k in ('UNDA_VISUAL_PILOT_EMAILS', 'UNDA_ADMIN_EMAILS')
              for v in env.get(k, '').split(',') if v.strip()}
    rows = run('/usr/bin/sudo', '-nHu', 'unda', '/usr/bin/env', '-i', 'PATH=/usr/bin:/bin', 'LANG=C.UTF-8',
               '/usr/bin/psql', '-XqAtw', '-v', 'ON_ERROR_STOP=1', '-d', 'unda', data=SQL).splitlines()
    require(len(rows) == 1)
    owner, brand, page, email = json.loads(rows[0])
    require(email.strip().lower() in pilots and ID.fullmatch(owner) and ID.fullmatch(brand) and PAGE.fullmatch(page))
    directory = DEST.parent.lstat()
    require(DEST.parent.resolve(strict=True) == DEST.parent and stat.S_ISDIR(directory.st_mode)
            and directory.st_uid == 0 and not directory.st_mode & 0o022)
    return owner, brand, page


def encoded(scope, secret, key):
    require(SECRET.fullmatch(secret))
    raw = base64.b64decode(key, validate=True)
    require(len(raw) == 32 and base64.b64encode(raw).decode() == key)
    values = ('true', secret, key, *scope)
    return ''.join(k + '=' + v + '\n' for k, v in zip(KEYS, values, strict=True)).encode('ascii')


def valid_file(scope):
    st = DEST.lstat()
    require(stat.S_ISREG(st.st_mode) and st.st_uid == st.st_gid == 0 and st.st_nlink == 1
            and stat.S_IMODE(st.st_mode) == 0o600 and st.st_size < 1024)
    data = DEST.read_bytes()
    fields = dict(line.split('=', 1) for line in data.decode('ascii').splitlines())
    require(hmac.compare_digest(data, encoded(scope, fields['META_APP_SECRET'], fields['META_TRIAL_KEY'])))


def install(scope):
    require(sys.stdin.isatty() and sys.stderr.isatty() and not os.path.lexists(DEST))
    with warnings.catch_warnings():
        warnings.simplefilter('error', getpass.GetPassWarning)
        secret = getpass.getpass('Meta App Secret (hidden): ')
        confirm = getpass.getpass('Repeat Meta App Secret (hidden): ')
    require(SECRET.fullmatch(secret) and hmac.compare_digest(secret, confirm))
    require(checked_scope(True) == scope)
    data = encoded(scope, secret, base64.b64encode(os.urandom(32)).decode())
    # Linux O_TMPFILE stays unnamed until the complete file is durable.
    # linkat fails if the destination exists, including a dangling symlink.
    directory = os.open(DEST.parent, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
    try:
        fd = os.open('.', os.O_TMPFILE | os.O_WRONLY, 0o600, dir_fd=directory)
        with os.fdopen(fd, 'wb') as stream:
            os.fchown(fd, 0, 0)
            os.fchmod(fd, 0o600)
            stream.write(data)
            stream.flush()
            os.fsync(fd)
            os.link('/proc/self/fd/' + str(fd), DEST.name, dst_dir_fd=directory, follow_symlinks=True)
            os.fsync(directory)
    finally:
        os.close(directory)


def main(mode):
    os.umask(0o077)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    require(mode in ('check', 'set', 'verify'))
    scope = checked_scope(mode == 'set')
    if mode == 'set':
        install(scope)
    exists = os.path.lexists(DEST)
    if exists:
        valid_file(scope)
    require(exists or mode == 'check')
    print('META_ENV_READY true')
    print('META_ENV_VALID', 'true' if exists else 'false')


if __name__ == '__main__':
    try:
        main('check' if len(sys.argv) == 1 else sys.argv[1] if len(sys.argv) == 2 else '')
    except (Exception, KeyboardInterrupt) as err:
        trace = err.__traceback__
        while trace and trace.tb_next and trace.tb_next.tb_frame.f_code.co_filename == str(SCRIPT):
            trace = trace.tb_next
        if trace:
            print("META_CHECK_LINE",trace.tb_lineno)
        print('META_ENV_READY false')
        sys.exit(1)
