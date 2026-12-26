"""Start one UNDA Instagram tick with only its dedicated pilot settings."""
import os
from pathlib import Path
import pwd
import re
import subprocess
import sys

NODE = '/usr/local/bin/node'
WORKER = 'scripts/instagram-autopilot.mts'
PIN = {
    'META_TRIAL_ENABLED': 'true',
    'META_TRIAL_PAGE_ID': '1549294398259662',
    'META_TRIAL_INSTAGRAM_ID': '17841449780554151',
    'META_TRIAL_INSTAGRAM_USERNAME': 'unda_pro',
    'META_TRIAL_BRANDS': '[]',
    'META_INSTAGRAM_CONFIG_ID': '2994863217553205',
    'META_INSTAGRAM_TRANSFER': 'true',
    'UNDA_ACCESS_MODE': 'closed-beta',
    'BILLING_MODE': 'flitt-sandbox',
}
ALLOWED = set(PIN) | {
    'META_TRIAL_OWNER_ID', 'META_TRIAL_BRAND_ID', 'META_APP_SECRET', 'META_TRIAL_KEY',
    'UNDA_BETA_MEMBER_IDS', 'BETTER_AUTH_URL',
    'UNDA_MOURNING_FILE', 'UNDA_MOURNING_DECLARATIONS',
    'AUTH_EMAIL_MODE', 'RESEND_API_KEY', 'RESEND_FROM', 'AUTH_EMAIL_FROM',
}


def web():
    pid = int(subprocess.check_output(
        ['/usr/bin/systemctl', 'show', 'unda-accounts.service', '-p', 'MainPID', '--value'],
        timeout=5, stderr=subprocess.DEVNULL))
    if pid <= 1:
        raise ValueError()
    return Path('/proc') / str(pid)


def environment(data, home):
    source = {}
    for item in data.split(b'\0'):
        if item:
            key, _, value = item.partition(b'=')
            source[key.decode()] = value
    if ('META_TRIAL_INSTAGRAM_BUSINESS_VERIFIED' in source
            or source.get('SOCIAL_PUBLISHING_ENABLED', b'false') != b'false'
            or source.get('SOCIAL_CONNECTION_CONTEXT_KEY') == source.get('META_TRIAL_KEY')):
        raise ValueError()
    env = {name: source[name].decode() for name in ALLOWED if name in source}
    if (any(env.get(name) != val for name, val in PIN.items())
            or not env.get('META_APP_SECRET') or not env.get('META_TRIAL_KEY')
            or env.get('BETTER_AUTH_URL') not in ('https://app.unda.pro', 'https://app.unda.pro/')
            or not env.get('META_TRIAL_OWNER_ID') or not env.get('META_TRIAL_BRAND_ID')
            or env['META_TRIAL_OWNER_ID'] not in env.get('UNDA_BETA_MEMBER_IDS', '').split(',')):
        raise ValueError()
    # Do not inherit the web DSN, Node flags, AI keys or other providers.
    env.update(USER='unda', LOGNAME='unda', HOME=home, NODE_ENV='production', LANG='C.UTF-8',
               PATH='/usr/local/bin:/usr/bin:/bin', SOCIAL_PUBLISHING_ENABLED='false',
               DATABASE_URL='postgresql:///unda?host=/var/run/postgresql', PGUSER='unda')
    return env


def main(args):
    owner = pwd.getpwnam('unda')
    root = Path.cwd()
    if (args not in ([], ['--check']) or os.getuid() != owner.pw_uid or os.geteuid() != owner.pw_uid
            or root.parent != Path('/srv/unda/releases') or not re.fullmatch('[a-f0-9]{12}', root.name)
            or Path(__file__).resolve() != root / 'scripts/autopilot-env.py'):
        raise ValueError()
    for path in (root, root / 'scripts', Path(__file__), root / WORKER):
        if path.resolve(strict=True) != path or path.stat().st_uid != 0 or path.stat().st_mode & 0o022:
            raise ValueError()
    proc = web()
    if proc.stat().st_uid != owner.pw_uid or (proc / 'cwd').resolve(strict=True) != root:
        raise ValueError()
    env = environment((proc / 'environ').read_bytes(), owner.pw_dir)
    if proc != web() or (proc / 'cwd').resolve(strict=True) != root:
        raise ValueError()
    if args:
        env['PGOPTIONS'] = '-c default_transaction_read_only=on'
    os.execve(NODE, [NODE, '--import', 'tsx', WORKER, *args], env)


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except Exception:
        print('AUTOPILOT_ENV_UNAVAILABLE')
        sys.exit(1)
