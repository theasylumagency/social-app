"""bash og [check|set|verify]. Local check by default. Only set creates a file."""
import getpass
from http.client import HTTPSConnection
import json
import os
from pathlib import Path
import pwd
import re
import resource
import socket
import ssl
import stat
import subprocess
import sys
import time
import warnings

DEST = Path('/etc/unda/omni.env')
OWNER = (0, 0)
KEY = re.compile(r'(?:AQ\.|AIza)[A-Za-z0-9_.-]{20,512}={0,2}')
MODEL = 'models/gemini-omni-1.2-flash'
SAFE_REASONS = frozenset({
    'API_KEY_INVALID', 'API_KEY_EXPIRED', 'API_KEY_SERVICE_BLOCKED',
    'API_KEY_IP_ADDRESS_BLOCKED', 'SERVICE_DISABLED', 'BILLING_DISABLED',
    'CONSUMER_INVALID', 'RATE_LIMIT_EXCEEDED', 'PREPAY_REQUIRED',
})


def require(ok):
    if not ok:
        raise RuntimeError()


def check_host():
    require(sys.flags.isolated and (os.geteuid(), os.getegid()) == OWNER
            and os.environ.get('SUDO_USER') == 'ubuntu'
            and socket.gethostname().split('.')[0] == 'unda-prod-01')
    pid = int(subprocess.check_output(
        ['/usr/bin/systemctl', 'show', 'unda-accounts.service', '-p', 'MainPID', '--value'],
        cwd='/', env={}, stderr=subprocess.DEVNULL, timeout=5))
    proc = Path('/proc') / str(pid)
    require(pid > 1 and proc.stat().st_uid == pwd.getpwnam('unda').pw_uid)
    require(re.fullmatch('/srv/unda/releases/[0-9a-f]{12}', str((proc / 'cwd').resolve(strict=True))))


def private(info, mode):
    require((info.st_uid, info.st_gid) == OWNER and stat.S_IMODE(info.st_mode) == mode)


def stored(directory):
    try:
        fd = os.open(DEST.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    except FileNotFoundError:
        return None
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(fd)
        private(info, 0o600)
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= 1024)
        line = stream.read(1025).decode('ascii')
    field, _, key = line.partition('=')
    require(field == 'GEMINI_API_KEY' and line.endswith('\n') and KEY.fullmatch(key[:-1]))
    return key[:-1]


def install(directory, key):
    # Linux unnamed temporary file. linkat fails if a file or symlink appeared.
    fd = os.open('.', os.O_TMPFILE | os.O_WRONLY, 0o600, dir_fd=directory)
    with os.fdopen(fd, 'wb') as stream:
        os.fchown(fd, *OWNER)
        os.fchmod(fd, 0o600)
        stream.write(f'GEMINI_API_KEY={key}\n'.encode('ascii'))
        stream.flush()
        os.fsync(fd)
        os.link('/proc/self/fd/' + str(fd), DEST.name, dst_dir_fd=directory, follow_symlinks=True)
        os.fsync(directory)


def prompt():
    require(sys.stdin.isatty() and sys.stderr.isatty())
    with warnings.catch_warnings():
        warnings.simplefilter('error', getpass.GetPassWarning)
        key = getpass.getpass('Gemini API key (hidden): ')
    if not KEY.fullmatch(key):
        print('OMNI_KEY_FORMAT invalid')
        raise ValueError()
    return key


def metadata(key, name):
    require(name in ('models', MODEL))
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_verify_locations('/etc/ssl/certs/ca-certificates.crt')
    # Direct HTTPS only. No proxy, redirect handling, query credentials or body logging.
    conn = HTTPSConnection('generativelanguage.googleapis.com', context=context, timeout=8)
    try:
        conn.request('GET', '/v1beta/' + name, headers={'X-Goog-Api-Key': key})
        response = conn.getresponse()
        if response.status == 200:
            return response.status, json.loads(response.read(1_048_576))
        # Only allow fixed reason codes. Provider error messages may contain credentials.
        if response.status in (400, 401, 403, 429):
            try:
                details = json.loads(response.read(16_384))['error']['details']
                for item in details:
                    reason = item.get('reason')
                    if reason in SAFE_REASONS:
                        return response.status, {'reason': reason}
            except (ValueError, KeyError, TypeError, AttributeError):
                pass
        return response.status, {}
    finally:
        conn.close()


def verify(key, retry):
    for delay in (0, 15, 45) if retry else (0,):
        if delay:
            print('OMNI_RETRY_SECONDS', delay, flush=True)
            time.sleep(delay)
        status, doc = metadata(key, 'models')
        if status not in (401, 403) or doc.get('reason') in ('PREPAY_REQUIRED', 'BILLING_DISABLED'):
            break
    if status != 200:
        print('OMNI_METADATA_HTTP', status)
        if doc.get('reason') in SAFE_REASONS:
            print('OMNI_REASON', doc['reason'])
        print('OMNI_AUTH', 'denied' if status in (400, 401, 403) else 'unconfirmed')
        return False
    names = [entry['name'] for entry in doc['models']]
    require(names and all(re.fullmatch(r'models/[\w.-]+', name) for name in names))
    print('OMNI_AUTH verified')
    visible = MODEL in names
    if not visible:
        try:
            status, doc = metadata(key, MODEL)
            visible = status == 200 and doc.get('name') == MODEL
        except Exception:
            pass  # The list already authenticated the key. Visibility is separate.
    print('OMNI_MODEL', 'visible' if visible else 'unconfirmed')
    return True


def run(mode):
    try:
        require(mode in ('check', 'set', 'verify'))
        check_host()
        require(DEST.parent.resolve(strict=True) == DEST.parent)
        directory = os.open(DEST.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            private(os.fstat(directory), 0o700)
            key = stored(directory)
            print('OMNI_ENV', 'present' if key else 'absent')
            if mode == 'check':
                return 0
            if mode == 'verify':
                return 0 if key and verify(key, False) else 1
            require(key is None)
            key = prompt()
            if not verify(key, True):
                return 1
            install(directory, key)
            print('OMNI_ENV installed')
            return 0
        finally:
            os.close(directory)
    except (Exception, KeyboardInterrupt):
        print('OMNI_STOPPED')
        return 1


if __name__ == '__main__':
    os.umask(0o077)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    sys.exit(run('check' if len(sys.argv) == 1 else sys.argv[1] if len(sys.argv) == 2 else ''))
