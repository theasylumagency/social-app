"""bash og [check|set|verify|paths]. Only set/paths can install a verified key."""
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
API_HOST = 'generativelanguage.googleapis.com'
# The OVH host's native IPv6 address fails Gemini's location check. Keep
# IPv6 available to the explicit 'paths' diagnostic, without changing host DNS.
GEMINI_FAMILY = socket.AF_INET
PATHS = ((socket.AF_INET, 'IPv4'), (socket.AF_INET6, 'IPv6'))
SAFE_REASONS = frozenset({
    'API_KEY_INVALID', 'API_KEY_EXPIRED', 'API_KEY_SERVICE_BLOCKED',
    'API_KEY_IP_ADDRESS_BLOCKED', 'API_KEY_HTTP_REFERRER_BLOCKED',
    'API_KEY_NOT_FOUND', 'API_KEY_DISABLED', 'API_KEY_LEAKED',
    'API_KEY_INVALID_FOR_API', 'API_KEY_UNSUPPORTED', 'AUTH_KEY_REQUIRED',
    'SERVICE_DISABLED', 'BILLING_DISABLED', 'LOCATION_UNSUPPORTED',
    'FREE_TIER_LOCATION', 'LOCATION_AND_BILLING',
    'BILLING_REQUIRED', 'MALFORMED_REQUEST', 'QUOTA_EXCEEDED',
    'CONSUMER_INVALID', 'RATE_LIMIT_EXCEEDED', 'PREPAY_REQUIRED',
})
RPC_STATUS = frozenset({
    'INVALID_ARGUMENT', 'FAILED_PRECONDITION', 'UNAUTHENTICATED',
    'PERMISSION_DENIED', 'RESOURCE_EXHAUSTED', 'OUT_OF_RANGE',
    'NOT_FOUND', 'UNAVAILABLE', 'INTERNAL', 'UNIMPLEMENTED',
    'INVALID_REQUEST', 'PARAMETER_UNKNOWN', 'PAYMENT_REQUIRED',
    'AUTHENTICATION_ERROR', 'RATE_LIMIT_EXCEEDED', 'INVALID_API_KEY',
    'API_KEY_INVALID', 'ACCESS_TOKEN_TYPE_UNSUPPORTED',
})
# Messages are used only for classification when ErrorInfo is missing or unfamiliar.
# Return fixed labels only. A message or even a detail's reason may contain a key.
MESSAGE_RULES = (
    ('FREE_TIER_LOCATION', r'(?:free tier|free of charge|free quota).{0,160}(?:location|region|country)|(?:location|region|country).{0,160}free tier'),
    ('LOCATION_AND_BILLING', r'(?:location|region|country).{0,160}(?:billing|prepay)|(?:billing|prepay).{0,160}(?:location|region|country)'),
    ('LOCATION_UNSUPPORTED', r'(?:location|country|region) (?:is )?(?:not supported|unsupported|not available)|not (?:available|supported) in (?:your|this) (?:location|country|region)'),
    ('PREPAY_REQUIRED', r'prepay(?:ment| billing)? (?:is )?required|(?:set up|purchase|add) prepay|(?:insufficient|positive) (?:prepaid|prepay) (?:credits|balance)|prepay (?:credit )?balance (?:is )?(?:empty|depleted)'),
    ('BILLING_DISABLED', r'billing (?:account )?(?:is (?:not enabled|disabled)|has been disabled)'),
    ('BILLING_REQUIRED', r'(?:requires? billing|enable billing|billing (?:is )?required|set up (?:a )?billing|billing (?:must|needs to) be enabled)'),
    ('SERVICE_DISABLED', r'api (?:has not been used|is (?:not enabled|disabled))|service (?:has been|is) disabled'),
    ('AUTH_KEY_REQUIRED', r'(?:requires?|use|provide|pass) (?:an? )?(?:authorization|auth) key|(?:authorization|auth) key (?:is )?required'),
    ('API_KEY_UNSUPPORTED', r'api keys? (?:are |is )?not supported|standard (?:api )?keys? (?:are |is )?(?:no longer|not) (?:supported|allowed|accepted)'),
    ('API_KEY_LEAKED', r'key (?:was |has been )?(?:reported as )?leaked'),
    ('API_KEY_EXPIRED', r'key (?:is |has )?expired'),
    ('API_KEY_INVALID', r'key (?:is )?(?:invalid|not valid|malformed)|invalid (?:api|authorization|auth) key|pass a valid api key'),
    ('MALFORMED_REQUEST', r'malformed (?:request|http)|invalid json payload|request contains an invalid argument|bad request syntax'),
)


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


def classify_failure(body):
    try:
        payload = json.loads(body)
    except (ValueError, RecursionError):
        return {'detail': 'UNREADABLE_ERROR_BODY'}
    error = payload.get('error') if isinstance(payload, dict) else None
    if not isinstance(error, dict):
        return {'detail': 'NO_ERROR_OBJECT'}
    result = {'detail': 'NO_REASON'}
    for status in (error.get('status'), error.get('code')):
        if isinstance(status, str) and status.upper() in RPC_STATUS:
            result['rpc'] = status.upper()
            break
    details = error.get('details')
    for detail in details if isinstance(details, list) else ():
        reason = detail.get('reason') if isinstance(detail, dict) else None
        if isinstance(reason, str) and reason in SAFE_REASONS:
            return {**result, 'detail': 'ERROR_INFO', 'reason': reason}
        if reason is not None:
            result['detail'] = 'UNRECOGNIZED_REASON'
    message = error.get('message')
    if isinstance(message, str):
        message = ' '.join(message.casefold().split())
        for label, pattern in MESSAGE_RULES:
            if re.search(pattern, message):
                return {**result, 'detail': 'MESSAGE_MATCH', 'reason': label}
    return result


class DirectHTTPS(HTTPSConnection):
    """Connect directly from this machine over the selected native address family."""

    def __init__(self, family, context):
        require(family in (socket.AF_INET, socket.AF_INET6))
        super().__init__(API_HOST, port=443, context=context, timeout=8)
        self.family = family
        self.tls = context

    def connect(self):
        # Preserve the Google hostname for SNI and certificate verification.
        records = socket.getaddrinfo(API_HOST, 443, self.family, socket.SOCK_STREAM, socket.IPPROTO_TCP)
        if not records:
            raise socket.gaierror()
        family, kind, proto, _, endpoint = records[0]
        require(family == self.family and endpoint[1] == 443)
        raw = socket.socket(family, kind, proto)
        try:
            raw.settimeout(self.timeout)
            raw.connect(endpoint)
            self.sock = self.tls.wrap_socket(raw, server_hostname=API_HOST)
        except BaseException:
            raw.close()
            raise


def metadata(key, name, family=GEMINI_FAMILY):
    require(name in ('models', MODEL))
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_verify_locations('/etc/ssl/certs/ca-certificates.crt')
    # Direct HTTPS only. No proxy, redirect handling, query credentials or body logging.
    conn = DirectHTTPS(family, context)
    try:
        conn.request('GET', '/v1beta/' + name, headers={'X-Goog-Api-Key': key})
        response = conn.getresponse()
        if response.status == 200:
            return response.status, json.loads(response.read(1_048_576))
        if response.status in (400, 401, 402, 403, 429):
            return response.status, classify_failure(response.read(16_384))
        return response.status, {}
    finally:
        conn.close()


def verify(key, retry, family=GEMINI_FAMILY):
    for delay in (0, 15, 45) if retry else (0,):
        if delay:
            print('OMNI_RETRY_SECONDS', delay, flush=True)
            time.sleep(delay)
        status, doc = metadata(key, 'models', family)
        if status != 401 or doc.get('reason') in (
            'PREPAY_REQUIRED', 'BILLING_DISABLED', 'BILLING_REQUIRED',
            'LOCATION_UNSUPPORTED', 'LOCATION_AND_BILLING', 'FREE_TIER_LOCATION',
            'API_KEY_LEAKED', 'API_KEY_EXPIRED',
            'AUTH_KEY_REQUIRED', 'API_KEY_UNSUPPORTED',
        ):
            break
    if status != 200:
        print('OMNI_METADATA_HTTP', status)
        if doc.get('rpc') in RPC_STATUS:
            print('OMNI_RPC_STATUS', doc['rpc'])
        if doc.get('detail') in ('NO_REASON', 'UNRECOGNIZED_REASON', 'NO_ERROR_OBJECT',
                                 'UNREADABLE_ERROR_BODY', 'ERROR_INFO', 'MESSAGE_MATCH'):
            print('OMNI_DETAIL', doc['detail'])
        if doc.get('reason') in SAFE_REASONS:
            print('OMNI_REASON', doc['reason'])
        # A 400 may be unrelated to credentials, e.g. a project precondition.
        denied = status in (401, 403) or doc.get('rpc') in (
            'UNAUTHENTICATED', 'PERMISSION_DENIED', 'INVALID_API_KEY', 'API_KEY_INVALID', 'AUTHENTICATION_ERROR') or (
            doc.get('reason') in SAFE_REASONS and doc['reason'].startswith(('API_KEY_', 'AUTH_KEY_')))
        print('OMNI_AUTH', 'denied' if denied else 'unconfirmed')
        return False
    names = [entry['name'] for entry in doc['models']]
    require(names and all(re.fullmatch(r'models/[\w.-]+', name) for name in names))
    print('OMNI_AUTH verified')
    visible = MODEL in names
    if not visible:
        try:
            status, doc = metadata(key, MODEL, family)
            visible = status == 200 and doc.get('name') == MODEL
        except Exception:
            pass  # The list already authenticated the key. Visibility is separate.
    print('OMNI_MODEL', 'visible' if visible else 'unconfirmed')
    return True


def compare_paths(key):
    verified = []
    for family, label in PATHS:
        print('OMNI_PATH', label, time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), flush=True)
        try:
            if verify(key, False, family):
                verified.append(label)
        except socket.gaierror:
            print('OMNI_NETWORK no_address')
        except ssl.SSLError:
            print('OMNI_NETWORK tls_failed')
        except TimeoutError:
            print('OMNI_NETWORK timeout')
        except OSError:
            print('OMNI_NETWORK connection_failed')
        except Exception:
            print('OMNI_NETWORK unexpected_response')
    print('OMNI_VERIFIED_PATHS', ','.join(verified) or 'none')
    return bool(verified)


def run(mode):
    try:
        require(mode in ('check', 'set', 'verify', 'paths'))
        check_host()
        require(DEST.parent.resolve(strict=True) == DEST.parent)
        directory = os.open(DEST.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            private(os.fstat(directory), 0o700)
            key = stored(directory)
            print('OMNI_ENV', 'present' if key else 'absent')
            if mode == 'check':
                return 0
            if mode in ('verify', 'set'):
                print('OMNI_PATH', dict(PATHS)[GEMINI_FAMILY])
            if mode == 'verify':
                return 0 if key and verify(key, False) else 1
            if mode == 'paths':
                candidate = key or prompt()
                if not compare_paths(candidate):
                    return 1
                if key:
                    return 0
                key = candidate
            else:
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
