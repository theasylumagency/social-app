"""One approved private video, fixed source and speech. No schedule, publishing or retry.
bash oc check validates the inputs. bash oc once submits at most once. bash oc reads the result.
"""
import base64
import fcntl
import grp
import json
import os
from pathlib import Path
import pwd
import resource
import shutil
import signal
import ssl
import stat
import struct
import sys
import tempfile
import time

sys.path.append(str(Path(__file__).resolve().parent))
import access
from access import require
from cups_cost import summarize
from cups_source import load_photo

ROOT = Path('/var/lib/unda-cups')
MOVIE = 'UNDA-Cups-01.mp4'
LIMIT = 64 * 1024 * 1024
SPEECH = 'ორი ერთნაირი ჭიქა? წყვილი კი, ზუსტად ერთნაირი — ვერა. ნახე, სად გაჩერდა ლურჯი მინანქარი. შენ რომელს აირჩევდი?'
PROMPT = f"""შექმენი ათწამიანი, ვერტიკალური, ფოტორეალისტური ვიდეო თანდართული ფოტოს მიხედვით. ერთი უწყვეტი კადრი კერამიკის სახელოსნოში. ზუსტად შეინარჩუნე ეს ორი ხელნაკეთი ჭიქა, მათი ფორმა, ზომების მცირე სხვაობა, თიხის წინწკლები და ლურჯი მინანქრის ნახატი. ჭიქები უძრავია, სახელურების გარეშე. მარცხენა ჭიქაზე ერთი წვრილი ლურჯი ზოლი თითქმის ძირამდე ჩამოდის. მარჯვენაზე მინანქარი კიდესთან ჩერდება. მინანქარი გამაგრებულია. ვერტიკალური კადრის შესავსებად გააგრძელე მუქი კედელი ზემოთ და ხის მაგიდა ქვემოთ.
დასაწყისში ორივე ჭიქა მთლიანად ჩანს. მარცხნიდან შემოსული რბილი შუქი მინანქარზე ირეკლება. კამერა ნელა უახლოვდება ლურჯ ზოლს. მზერა რბილად გადადის მარჯვენა ჭიქის კიდეზე. ბოლო კითხვაზე ორივე ჭიქა ერთ კადრშია, მკაფიოდ და სრულად.
პირველივე წამიდან კადრს მიღმა ერთი ადამიანი თბილი, მშვიდი, სასაუბრო ხმით ბუნებრივ ქართულად ამბობს ზუსტად ამ სიტყვებს და ბოლო კითხვას კადრის დასრულებამდე ასრულებს.
„{SPEECH}“
მხოლოდ ეს ხმა ისმოდეს. მუსიკის გარეშე. კადრში არ გამოჩნდეს ადამიანი, ხელები, ტექსტი, სუბტიტრები ან ლოგო."""


def make_request(photo):
    return json.dumps({
        'model': 'gemini-omni-1.2-flash',
        'input': [{'type': 'image', 'mime_type': 'image/jpeg',
                   'data': base64.b64encode(photo).decode('ascii')},
                  {'type': 'text', 'text': PROMPT}],
        'response_format': {'type': 'video', 'aspect_ratio': '9:16',
                            'resolution': '720p', 'duration': '10s'},
        'background': False, 'stream': False, 'store': False,
    }, ensure_ascii=False).encode('utf8')


def credentials():
    require(access.DEST.parent.resolve(strict=True) == access.DEST.parent)
    fd = os.open(access.DEST.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        access.private(os.fstat(fd), 0o700)
        key = access.stored(fd)
        require(key)
        return key
    finally:
        os.close(fd)


def directory():
    group = grp.getgrnam('ubuntu')
    require(group.gr_gid == pwd.getpwnam('ubuntu').pw_gid and set(group.gr_mem) <= {'ubuntu'})
    require(ROOT.parent.resolve(strict=True) == ROOT.parent)
    try:
        ROOT.mkdir(mode=0o700)
    except FileExistsError:
        pass
    else:
        os.chown(ROOT, 0, group.gr_gid)
        os.chmod(ROOT, 0o750)
    st = ROOT.lstat()
    require(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and st.st_gid == group.gr_gid
            and stat.S_IMODE(st.st_mode) == 0o750)
    return group.gr_gid


def put(name, data, share_gid=None):
    # Only the MP4 can be read by the SSH account. No web server serves this directory.
    with tempfile.NamedTemporaryFile(dir=ROOT, delete=False) as f:
        f.write(data)
        if share_gid is not None:
            os.fchown(f.fileno(), os.geteuid(), share_gid)
            os.fchmod(f.fileno(), 0o640)
        os.fsync(f.fileno())
    os.replace(f.name, ROOT / name)


def submit(key, body, directory_fd):
    # Finish the TLS handshake before consuming the single durable submission slot.
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_verify_locations('/etc/ssl/certs/ca-certificates.crt')
    connection = access.DirectHTTPS(access.GEMINI_FAMILY, context)
    try:
        connection.connect()
        connection.sock.settimeout(900)
        with (ROOT / 'submitted').open('xb') as f:
            f.write(time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()).encode('ascii'))
            f.flush()
            os.fsync(f.fileno())
        os.fsync(directory_fd)
        connection.request('POST', '/v1beta/interactions', body=body,
                           headers={'Content-Type': 'application/json', 'x-goog-api-key': key})
        response = connection.getresponse()
        if response.status != 200:
            detail = access.classify_failure(response.read(16_384))
            put('failure.json', json.dumps({'http': response.status, **detail}).encode())
            return
        raw = response.read(LIMIT + 1)
        require(0 < len(raw) <= LIMIT)
        # Save before parsing, so a parser failure can be recovered without a second POST.
        put('response.json', raw)
        os.fsync(directory_fd)
    finally:
        connection.close()


def extract(doc):
    require(doc.get('status', 'completed') == 'completed')
    parts = [part for step in doc.get('steps', []) if step.get('type') == 'model_output'
             for part in step.get('content', []) if part.get('type') == 'video']
    if not parts and isinstance(doc.get('output_video'), dict):
        parts = [doc['output_video']]
    if not parts:
        parts = [part for part in doc.get('outputs', []) if part.get('type') == 'video']
    require(len(parts) == 1 and parts[0].get('mime_type', 'video/mp4') == 'video/mp4')
    content = base64.b64decode(parts[0]['data'], validate=True)
    require(len(content) > 128 and content[4:8] == b'ftyp')
    return content


def boxes(data):
    pos = 0
    while pos + 8 <= len(data):
        size, name = struct.unpack_from('>I4s', data, pos)
        start = pos + 8
        if size == 1:
            size, = struct.unpack_from('>Q', data, start)
            start += 8
        end = pos + size if size else len(data)
        require(start <= end <= len(data))
        yield name, data[start:end]
        pos = end


def media_info(content):
    # Inspect the container, without installing a media decoder on the production host.
    moov = next(p for kind, p in boxes(memoryview(content)) if kind == b'moov')
    info = {'bytes': len(content), 'audio_track': False}
    for name, payload in boxes(moov):
        if name == b'mvhd':
            offset = 20 if payload[0] == 1 else 12
            scale, ticks = struct.unpack_from('>IQ' if offset == 20 else '>II', payload, offset)
            if scale:
                info['seconds'] = round(ticks / scale, 3)
        if name == b'trak':
            track = dict(boxes(payload))
            mdia = dict(boxes(track[b'mdia']))
            handler = mdia[b'hdlr'][8:12]
            if handler == b'soun':
                info['audio_track'] = True
            if handler == b'vide':
                width, height = struct.unpack('>II', track[b'tkhd'][-8:])
                info.update(width=width >> 16, height=height >> 16)
    return info


def saved(gid):
    if (ROOT / 'failure.json').exists():
        error = json.loads((ROOT / 'failure.json').read_bytes())
        print('OMNI_HTTP', int(error['http']))
        for code in ('rpc', 'reason'):
            if error.get(code) in access.RPC_STATUS | access.SAFE_REASONS:
                print('OMNI_ERROR', error[code])
        return 1
    if (ROOT / 'response.json').exists():
        doc = json.loads((ROOT / 'response.json').read_bytes())
        cost = summarize(doc.get('usage'))
        put('cost.json', json.dumps(cost).encode())
        print('OMNI_USAGE', json.dumps(cost, separators=(',', ':')))
        if doc.get('status') in ('failed', 'cancelled', 'incomplete', 'in_progress', 'requires_action'):
            print('OMNI_RESULT', doc['status'])
            return 1
        content = extract(doc)
        if not (ROOT / MOVIE).exists():
            put(MOVIE, content, gid)
        else:
            require((ROOT / MOVIE).read_bytes() == content)
        try:
            print('OMNI_MEDIA', json.dumps(media_info(content), separators=(',', ':')))
        except Exception:
            print('OMNI_MEDIA unconfirmed')
        print('OMNI_PRIVATE_VIDEO', ROOT / MOVIE)
        return 0
    return None


def run(mode):
    access.check_host()
    gid = directory()
    directory_fd = os.open(ROOT, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
    try:
        try:
            fcntl.flock(directory_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print('OMNI_RUNNING')
            return 2
        result = saved(gid)
        if result is not None:
            return result
        if (ROOT / 'submitted').exists():
            print('OMNI_OUTCOME_UNKNOWN no_retry')
            return 2
        if mode == 'status':
            print('OMNI_NOT_STARTED')
            return 2
        require(mode in ('check', 'once'))
        photo = load_photo()
        print('OMNI_SOURCE verified', len(photo), flush=True)
        body = make_request(photo)
        key = credentials()
        require(shutil.disk_usage(ROOT).free > 4 * LIMIT)
        require(access.verify(key, False))
        if mode == 'check':
            print('OMNI_READY no_generation')
            return 0
        print('OMNI_START single_private_video', flush=True)
        submit(key, body, directory_fd)
        result = saved(gid)
        return 1 if result is None else result
    finally:
        os.close(directory_fd)


if __name__ == '__main__':
    os.umask(0o077)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    try:
        require(len(sys.argv) <= 2 and sys.flags.isolated)
        sys.exit(run(sys.argv[1] if len(sys.argv) == 2 else 'status'))
    except (Exception, KeyboardInterrupt) as exc:
        if str(exc) == 'OMNI_SOURCE_UNAVAILABLE':
            print('OMNI_SOURCE_UNAVAILABLE')
        elif (ROOT / 'submitted').exists():
            print('OMNI_STOPPED after_reservation no_retry')
        else:
            print('OMNI_STOPPED before_submission')
        sys.exit(1)
