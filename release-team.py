"""Put the team section on unda.pro/social, or take it off again.
Run as ubuntu on unda-prod-01, from a clean checkout. One command does it all:

    sudo python3 -I release-team.py [12+ hex SHA]         # check, back up, publish, verify
    sudo python3 -I release-team.py [12+ hex SHA] undo    # take the section off again

Only the static Social page and two new assets change. The app, database,
proxy, credentials and payments are not touched. The new directory replaces
the old one in a single step. If anything is wrong afterwards, the old one
comes back by itself. Undo edits the page that is live at that moment, so
later releases of the public pages are kept.
"""
import ctypes
import fcntl
import hashlib
import os
from pathlib import Path
import pwd
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time

SCRIPT = Path(__file__).resolve()
CONF = Path('/etc/nginx/sites-enabled/unda-public')
ROOT = re.compile(r'(?m)^[ \t]*root (/var/www/unda-public/cabinet-[a-f0-9]{12});[ \t]*$')
BACKUPS = Path('/var/backups')
PAGE = 'social/index.html'
ASSETS = {'assets/team.css', 'assets/team.js'}
TOOLS = ('team.mjs', 'team.css', 'team.js')
SECTION = re.compile(rb'<section class="team" id="team".*?</section>\n', re.S)
LINKS = re.compile(rb'<link rel="stylesheet" href="/assets/team\.css\?v=[a-f0-9]{12}">\n'
                   rb'<script defer src="/assets/team\.js\?v=[a-f0-9]{12}"></script>\n')


def say(text):
    print(text, flush=True)


def require(ok, why):
    if not ok:
        raise RuntimeError(why)


def run(*args, timeout=60):
    p = subprocess.run([str(a) for a in args], cwd='/', stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)
    if p.returncode:
        text = p.stderr.decode(errors='replace').strip()
        found = re.search(r'(?m)^\w*Error: .+$', text)
        raise RuntimeError(f'{args[0]} failed ({p.returncode}) ' + (found[0] if found else text[-160:]))
    return p.stdout


def git(*args):
    return run('sudo', '-Hu', 'ubuntu', 'git', '-C', SCRIPT.parent, *args)


def node(*args):
    return run('sudo', '-Hu', 'unda', 'env', '-i', 'LANG=C.UTF-8', 'HOME=' + pwd.getpwnam('unda').pw_dir,
               'PATH=' + os.environ['PATH'], 'node', *args)


def public_root():
    require(CONF.is_file() and not CONF.is_symlink(), 'public site configuration')
    found = ROOT.findall(CONF.read_text())
    require(len(found) == 1, 'public site directory')
    live = Path(found[0])
    require(live.is_dir() and live.resolve() == live and live.stat().st_uid == 0, 'public site directory')
    return live


def files_of(root):
    require(not run('find', root, '!', '-type', 'f', '!', '-type', 'd', '-print', '-quit'), 'the public directory contains links')
    return {p.relative_to(root).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(root.rglob('*')) if p.is_file()}


def probe(live):
    """What a visitor receives must be exactly the files in this directory."""
    names = [p.relative_to(live).as_posix() for p in live.rglob('*.html')]
    names += sorted(name for name in {'assets/main.css', 'assets/main.js', *ASSETS} if (live / name).is_file())
    require(PAGE in names, 'public pages')
    for name in names:
        route = name[:-len('index.html')].rstrip('/') if name.endswith('index.html') else name
        body = run('curl', '-q', '--noproxy', '*', '--resolve', 'unda.pro:443:127.0.0.1', '--max-time', '10', '-fsS',
                   'https://unda.pro/' + route, timeout=15)
        require(body == (live / name).read_bytes(), 'public page differs /' + route)


def without_team(html):
    return LINKS.sub(b'', SECTION.sub(b'', html))


def build(live, before, commit, undo, work):
    """The new site in a private copy. Nothing is published here."""
    stage, tools = work / 'site', work / 'tools'
    tools.mkdir()
    for name in TOOLS:
        (tools / name).write_bytes(git('cat-file', 'blob', commit + ':scripts/public/' + name))
    run('chmod', '-R', 'a+rX', tools)
    run('cp', '-a', live, stage)
    require(files_of(stage) == before, 'the public pages changed meanwhile')
    run('chown', '-R', 'unda:unda', stage)
    node(tools / 'team.mjs', stage, *(['--remove'] if undo else []))
    run('chown', '-R', 'root:root', stage)
    run('chmod', '-R', 'a+rX,go-w', stage)
    after = files_of(stage)
    changed = {name for name in before.keys() | after.keys() if before.get(name) != after.get(name)}
    require(changed <= {PAGE, *ASSETS}, 'unexpected change of the public pages')
    require((ASSETS & after.keys()) == (set() if undo else ASSETS), 'team assets')
    # Apart from the section itself, every byte of the page stays as it was.
    old, new = (live / PAGE).read_bytes(), (stage / PAGE).read_bytes()
    require(without_team(new) == without_team(old), 'unexpected change of the Social page')
    require(new.count(b'id="team"') == (0 if undo else 1), 'team section')
    return stage, after


def exchange(live, stage):
    """Both directories change places in one step, so no visitor gets a mixture."""
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.renameat2(-100, os.fsencode(live), -100, os.fsencode(stage), 2):
        raise RuntimeError('public directory exchange, error ' + str(ctypes.get_errno()))


def execute(prefix, undo):
    commit = git('rev-parse', '--verify', 'HEAD').decode().strip()
    require(commit.startswith(prefix), 'the checkout is at another commit')
    require(SCRIPT.read_bytes() == git('cat-file', 'blob', commit + ':' + SCRIPT.name), 'local script changed')

    say('1/4 ვამოწმებ საიტს...')
    live = public_root()
    before = files_of(live)
    probe(live)
    work = Path(tempfile.mkdtemp(prefix='.team.', dir=live.parent))
    swapped = restored = False
    try:
        work.chmod(0o711)
        say('2/4 ვამზადებ ახალ გვერდს ცალკე ასლში...')
        stage, after = build(live, before, commit, undo, work)
        if after == before:
            say('საიტი უკვე ასეა. არაფერი შეცვლილა.')
            return
        say('3/4 ვინახავ ახლანდელ საიტს...')
        backup = Path(tempfile.mkdtemp(prefix='unda-team-' + time.strftime('%Y%m%d-'), dir=BACKUPS))
        run('cp', '-a', live, backup / 'site')
        require(files_of(backup / 'site') == before, 'copy of the public pages')
        say('4/4 ვრთავ და ვამოწმებ...')
        # Keep the switch and any recovery together if the console disconnects.
        signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGHUP, signal.SIGINT, signal.SIGTERM])
        require(files_of(live) == before and public_root() == live, 'the public pages changed meanwhile')
        exchange(live, stage)
        swapped = True
        try:
            require(files_of(live) == after, 'public pages')
            probe(live)
        except BaseException:
            exchange(live, stage)
            require(files_of(live) == before, 'recovery')
            probe(live)
            restored = True
            raise
    except BaseException:
        if restored:
            say('ახალი გვერდი სწორად ვერ ჩაირთო, ამიტომ წინა საიტი დავაბრუნე.')
        elif swapped:
            say('ყურადღება: წინა საიტის დაბრუნება ვერ დადასტურდა.')
        else:
            say('საიტი არ შეცვლილა.')
        raise
    finally:
        # After an unconfirmed recovery both directories stay for inspection.
        if restored or not swapped or sys.exc_info()[0] is None:
            shutil.rmtree(work, ignore_errors=True)
    say('TEAM_BACKUP ' + str(backup))
    say('TEAM_UNDONE' if undo else 'TEAM_LIVE')
    say('მზადაა. გუნდის ბლოკი მოხსნილია.' if undo else 'მზადაა. ნახე: https://unda.pro/social#team')


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    try:
        os.umask(0o022)
        os.environ['PATH'] = '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
        require(os.geteuid() == 0 and os.environ.get('SUDO_USER') == 'ubuntu'
                and socket.gethostname().split('.')[0] == 'unda-prod-01', 'run on unda-prod-01 as ubuntu with sudo')
        args = sys.argv[1:]
        undo = args[-1:] == ['undo']
        args = args[:-1] if undo else args
        require(not args or len(args) == 1 and re.fullmatch('[0-9a-f]{12,40}', args[0]), 'unknown arguments')
        with open('/run/lock/unda-public.lock', 'a') as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise RuntimeError('another release is running') from None
            execute(args[0] if args else '', undo)
    except Exception as error:
        say('TEAM_STOP ' + (str(error)[:240] if type(error) is RuntimeError else type(error).__name__))
        say('ეს ტექსტი დააკოპირე და გამომიგზავნე.')
        sys.exit(1)
