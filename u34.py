"""UNDA closed beta email release. App and workers only.

bash u34 manifest [local-parent]   compare committed sources offline
bash u34 c | check                 configuration flags or read-only preflight
bash u34 t | p                     isolated tests or tests and private build
bash u34 s | v | d | rollback      switch, verify, diagnostics or restore u33

No schema, proxy, public site, member list or environment edits. Only the
separate operator can enable an invitation. Live checks use anonymous GETs.
"""
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import resource
import shutil
import socket
import sys

HERE = Path(__file__).resolve()
spec = importlib.util.spec_from_file_location("routing_release", HERE.with_name("u33.py"))
u33 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(u33)
u29, u28, uv = u33.u29, u33.u28, u33.uv
vr, weekly, ms, r, p, m, y, rf, need = uv.vr, uv.weekly, uv.ms, uv.r, uv.p, uv.m, uv.y, uv.rf, uv.need
BASE = u29.BASE = ms.BASE = rf.BASE = p.s.BASE = "882f43d132c4a7cdbc65813e7ef2e3447d82c321"
OLD = u29.OLD = u28.OLD = uv.OLD = ms.OLD = rf.OLD = y.OLD = ms.h.OLD = ms.b.n.PREVIOUS = m.PREVIOUS = r.ROOT / BASE[:12]
TOOLS = {"u34", "u34.py", "u34-files", "m34", "m34.py"}
EMAIL = "UNDA_BETA_EMAIL_INVITE"
AUTH_SQL = "db/migrations/0003_auth.sql"
REQUIRED = {"src/app/beta/login/route.ts", "src/app/(auth)/login/page.tsx", "src/app/(auth)/auth-form.tsx",
            "src/lib/auth/beta-email.ts", "tests/beta-email.test.mts", "tests/beta-email.integration.test.mts"}
UNIT_TESTS = u33.UNIT_TESTS | {"tests/beta-review.test.mts", "tests/beta-session.test.mts", "tests/auth-emails.test.mts"}
DB_TESTS = u33.DB_TESTS | {"tests/auth.integration.test.mts"}


def out(*args):
    p.out("U34", *args)


def manifest(head, parent=BASE):
    if parent == BASE:
        r.git("merge-base", "--is-ancestor", u33.PUBLIC, BASE)
    r.git("merge-base", "--is-ancestor", parent, head)
    names = r.blob(head, "u34-files").decode().splitlines()
    files = set(names)
    need(names == sorted(files) and all(
        p.s.ALLOWED.fullmatch(name) and Path(name).as_posix() == name and ".." not in Path(name).parts
        and ".env" not in name and name not in r.HOST_OWNED and (
            name == "src/app/beta/login/route.ts"
            or name.startswith(("src/lib/auth/", "src/app/(auth)/")) and name.endswith((".ts", ".tsx"))
            or name.startswith("tests/") and name.endswith((".mts", ".ts", ".mjs"))
        ) for name in files), "invalid or unsorted u34-files")
    need(REQUIRED <= files, "incomplete auth release")
    delta = set(r.git("diff", "--no-renames", "--name-only", "-z", parent, head).decode().split("\0")) - {""}
    need(delta == files | TOOLS, "unexpected diff " + str(sorted(delta ^ (files | TOOLS))))
    # Preserve u33's regression suites. The database tests use only the
    # schema and synthetic fixtures in the inherited, disposable cluster.
    previous = set()
    for source in ("vr27-files", "uv-files", "u28-files", "u29-files", "u32-files", "u33-files"):
        previous.update(r.blob(head, source).decode().splitlines())
    for name in files | previous:
        if name.startswith("tests/") and name.endswith((".test.mts", ".test.mjs")):
            if ".integration." in name or name in ("tests/strategy-council.test.mts", "tests/beta-auth.test.mts"):
                DB_TESTS.add(name)
            elif name not in DB_TESTS:
                UNIT_TESTS.add(name)
    need(not UNIT_TESTS & DB_TESTS, "test suites overlap")
    ms.FILES = files | vr.FIXTURES | {"scripts/public/google-privacy.mjs", "tests/short-study-fixture.ts",
                                      "tests/social-connections-fixture.ts", "src/lib/auth/email-layout.ts",
                                      "src/lib/auth/email-artwork.ts", "src/lib/auth/email-messages.ts"}
    ms.TESTS, ms.DB_TESTS = UNIT_TESTS, DB_TESTS
    y.FILES = ms.FILES | UNIT_TESTS | DB_TESTS
    y.TOOLS = ms.PRIOR | ms.TOOLS | weekly.TOOLS | vr.TOOLS | uv.TOOLS | u28.TOOLS | u29.TOOLS | u33.u30.TOOLS | u33.TOOLS | TOOLS | {
        "u32", "u32.py", "u32-files", "brands.py", "ut27", "ut27.py", "ut27-files",
    }
    helpers = y.TOOLS | p.HELPERS | p.DEPLOY
    if parent != BASE:
        # Local source bundles need not contain obsolete shell launchers.
        helpers = {name for name in helpers if name.endswith(".py")} | TOOLS
    for name in sorted(y.FILES | helpers):
        path = HERE.parent / name
        need(path.resolve() == path and path.is_file() and path.read_bytes() == r.blob(head, name),
             "source drift " + name)
    entries = r.git("ls-tree", "-r", "-z", head).split(b"\0")
    regular = {entry.split(b"\t", 1)[1] for entry in entries if entry.startswith(b"100644 blob ")}
    # ms.test_copy adds the complete migrations tree only to the isolated test copy.
    need(AUTH_SQL.encode() in regular, "missing auth test migration")
    for name in sorted(y.FILES):
        need(name not in r.HOST_OWNED and name.encode() in regular, "source mode " + name)
    out("MANIFEST_OK", head[:12], len(files), "CHANGED", len(y.FILES), "STAGED",
        len(UNIT_TESTS), "UNIT", len(DB_TESTS), "DB")


def seal(save, target, head, create=False):
    weekly.protected(save)
    proof = save / "u34-ready.json"
    record = dict(head=head, app=BASE, public=u33.PUBLIC, unit=sorted(UNIT_TESTS), database=sorted(DB_TESTS))
    for f in (save / "isolated.log", save / "test.log", save / "build.log", target / ".next/BUILD_ID",
              target / ".next/server/app/beta/login/route.js", target / ".next/server/app/(auth)/login/page.js"):
        need(f.resolve() == f and f.is_file() and f.stat().st_uid == 0 and not f.stat().st_mode & 0o022,
             "unsafe build receipt " + f.name)
        record[f.name] = hashlib.sha256(f.read_bytes()).hexdigest()
    if create:
        with proof.open("x") as stream:
            json.dump(record, stream, sort_keys=True)
            stream.flush()
            os.fsync(stream.fileno())
    need(proof.resolve() == proof and proof.is_file() and proof.stat().st_uid == 0 and
         not proof.stat().st_mode & 0o077 and json.loads(proof.read_text()) == record,
         "prepared test or build receipt changed")


def anonymous_probes(formats, direct=False):
    # y.switch calls this after restart and during recovery. Never sign in,
    # request a verification message, send credentials or start an OAuth flow.
    host = "http://127.0.0.1:3000" if direct else r.ORIGIN

    def get(path, *expected):
        raw = p.run_probe("curl", "-q", "--noproxy", "*", "--http1.1", "--resolve", "app.unda.pro:443:127.0.0.1",
                          "--interface", "127.0.0.2", "-sS", "--max-time", "12", "-i", "-H", "Host: app.unda.pro",
                          "-H", "X-Forwarded-Proto: https", host + path)
        headers, sep, body = raw.partition(b"\r\n\r\n")
        status = int(headers.split()[1]) if sep else 0
        need(status in expected, "anonymous response " + path)
        if 300 <= status < 400:
            location = re.search(rb"(?im)^location: *([^\r\n]+)", headers)
            destination = "/login" if path == "/login?register=1" else "/"
            need(location and location[1].decode() in (destination, r.ORIGIN + destination), "redirect " + path)
        return body

    home = get("/beta/home" if direct else "/", 200)
    need(b'href="/login"' in home, "guest home")
    login = get("/login", 200)
    need(b"/beta/login" in login and b'href="/register' not in login and b"current-password" in login,
         "member login")
    need(b"Meta reviewer sign in" in get("/beta/login", 200), "review form")
    register = get("/login?register=1", 200, 303, 307)
    # Even an active invitation requires mailbox proof before password entry.
    need(b"new-password" not in register, "password form without email proof")
    if not r.environment().get(EMAIL):
        need(b'data-email-invite="active"' not in register and b'href="/login?register=1"' not in login,
             "unexpected email registration")
    get("/api/meta/review", 404)
    get("/api/beta/member", 401 if direct else 404)
    if not direct:
        for path in ("/register", "/research", "/cabinet", "/admin", "/sandbox"):
            get(path, 302)
        get("/api/auth/sign-up/email", 403)
        get("/api/meta/trial", 401, 403)
        for path in ("/privacy", "/terms", "/refunds", "/account-mark.svg"):
            get(path, 200)
    out("ANONYMOUS_OK", "local" if direct else "HTTPS")


def main(mode):
    need(mode in ("check", "t", "p", "s", "v", "d", "rollback", "c"), "action")
    head = r.git("rev-parse", "--verify", "HEAD").decode().strip()
    manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ("unda-u34-" + target.name)
    tests = r.BACKUPS / ("unda-u34-tests-" + target.name)
    if mode == "d":
        for directory, logs in ((tests, ("integration.log", "unit.log")), (save, ("test.log", "build.log"))):
            if directory.exists():
                weekly.protected(directory)
                for log in logs:
                    ms.diagnostics(directory / log)
        return
    active = r.working(r.WEB)
    out(active.name, "->", target.name)
    need(active in (OLD, target) and target != OLD, "active release changed")
    baseline = r.BACKUPS / ("unda-u33-" + OLD.name)
    weekly.protected(baseline)
    need((baseline / "commit").read_text() == BASE, "baseline checkpoint")
    if mode == "c":
        env = r.environment()
        out("CONFIG", json.dumps({"U34_LIVE": active == target, "CLOSED_BETA": env.get("UNDA_ACCESS_MODE") == "closed-beta",
                                  "EMAIL_SETTING_PRESENT": bool(env.get(EMAIL)),
                                  "GOOGLE_SETTING_PRESENT": bool(env.get("UNDA_BETA_GOOGLE_INVITE"))}, sort_keys=True))
        return
    ms.out = y.out = rf.out = uv.out = u28.out = out
    uv.check_app = u28.check_stage
    # Keep u33's runtime checks and apply anonymous probes to both directions.
    ms.x.probes = y.x.probes = anonymous_probes
    inherited_settings = ms.settings

    def settings():
        checked = inherited_settings()
        checked.update({k: v for k, v in r.environment().items()
                        if k.startswith(("ZERNIO_", "UNDA_BETA_", "UNDA_REVIEW_", "AUTH_EMAIL_", "SMTP_", "RESEND_"))})
        return checked

    ms.settings = settings
    previous = ms.settings()
    p.timers(active)
    u28.baseline_database()
    need(u28.migrated(), "missing u28 migration")
    r.sql("""BEGIN READ ONLY;
        SELECT id,email,name,"emailVerified" FROM auth_user LIMIT 0;
        SELECT id,"userId","providerId","accountId",issuer,password,"updatedAt" FROM auth_account LIMIT 0;
        SELECT id,identifier,value,"expiresAt","createdAt" FROM auth_verification LIMIT 0;
        COMMIT;""")
    u33.public_check()
    rf.worker(active)
    r.validate(OLD)
    ms.operator_check(active)
    u29.baseline_sources()
    if active == target:
        u28.check_stage(save, head, target, True)
        if mode == "rollback":
            need(not previous.get(EMAIL), "close email invitation with m34 before rollback")
            u33.flows_idle()
            uv.switch(save, head, target, False, previous)
            out("ROLLED_BACK", OLD.name, "APP_WORKERS_OK")
            return
        seal(save, target, head)
        uv.media_tools()
        anonymous_probes(True)
        out("VERIFIED", target.name, "APP_PUBLIC_BETA_WORKERS_OK")
        return
    need(mode not in ("rollback", "v"), "inactive patch")
    need(not previous.get(EMAIL), "unexpected email invitation on u33")
    r.services(OLD)
    uv.media_tools()
    if mode in ("check", "s"):
        anonymous_probes(True)
    out("PREFLIGHT_OK")
    if mode == "check":
        return
    tests.mkdir(mode=0o700, exist_ok=True)
    weekly.protected(tests)
    if mode == "t":
        u29.test_copy(head, tests, True)
        return
    fresh = not os.path.lexists(save)
    if fresh:
        need(not os.path.lexists(target), "missing checkpoint")
        u29.test_copy(head, tests, False)
        r.TESTS = sorted(UNIT_TESTS)
        try:
            r.app = uv.isolated
            r.stage(OLD, target, save, head, sorted(y.FILES), app_only=True)
        finally:
            r.app = uv.app
        m.snapshot_workers(save, target)
        weekly.protected(save)
        shutil.copyfile(tests / "integration.log", save / "isolated.log")
    u28.check_stage(save, head, target, False)
    seal(save, target, head, fresh)
    out("PREPARED" if fresh else "VERIFIED_PREPARATION", target.name)
    if mode == "s":
        p.g.ready()
        uv.idle()
        u33.flows_idle()
        u28.backup(save)
        u29.baseline_sources()
        ms.operator_check(OLD)
        need(ms.settings() == previous and u28.migrated(), "runtime drift")
        u33.public_check()
        seal(save, target, head)
        u33.flows_idle()
        uv.switch(save, head, target, True, previous)
        out("LIVE_OK", target.name, "APP_PUBLIC_BETA_WORKERS_OK")


if __name__ == "__main__":
    try:
        mode = sys.argv[1] if len(sys.argv) > 1 else "check"
        if mode == "manifest":
            need(len(sys.argv) in (2, 3), "manifest arguments")
            parent = sys.argv[2] if len(sys.argv) == 3 else BASE
            need(re.fullmatch(r"[0-9a-f]{7,40}", parent), "invalid parent")
            r.git = lambda *args: r.run("git", "-C", HERE.parent, *args)
            manifest(r.git("rev-parse", "--verify", "HEAD").decode().strip(), parent)
            sys.exit(0)
        need(len(sys.argv) <= 2, "arguments")
        os.umask(0o077)
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        os.environ["PATH"] = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
        need(os.geteuid() == 0 and os.environ.get("SUDO_USER") == "ubuntu"
             and socket.gethostname().split(".")[0] == "unda-prod-01", "server only")
        with open("/run/lock/unda-public.lock", "a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            main(mode)
    except Exception as exc:
        out("STOP", str(exc)[:160] if type(exc) is RuntimeError else type(exc).__name__)
        sys.exit(1)
