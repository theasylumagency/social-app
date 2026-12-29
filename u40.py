"""Director dialogue and Georgian dictation. No migration or account changes.

bash u40 manifest [local-parent]   verify the committed application diff
bash u40 c | check                 status or read-only preflight
bash u40 t | p                     isolated suites or private production build
bash u40 s | v | d | rollback      deploy, verify, diagnose or return to u39

bash u40 site | unsitemic          install or roll back public dictation separately
Both directions keep the u35 schema, discount policy and all purchases.
The shared deployment lock also serializes the separate price management tool.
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
spec = importlib.util.spec_from_file_location("studio_release", HERE.with_name("u39.py"))
u39 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(u39)
u38 = u39.u38
u37 = u38.u37
u36 = u37.u36
u35 = u36.u35
u34 = u35.u34
u33, u29, u28, uv = u34.u33, u34.u29, u34.u28, u34.uv
vr, weekly, ms, r, p, m, y, rf, need = uv.vr, uv.weekly, uv.ms, uv.r, uv.p, uv.m, uv.y, uv.rf, uv.need
BASE = u29.BASE = ms.BASE = rf.BASE = p.s.BASE = "8880d4ec7104c589d691e1e387fd95f64cc414f3"
OLD = u29.OLD = u28.OLD = uv.OLD = ms.OLD = rf.OLD = y.OLD = ms.h.OLD = ms.b.n.PREVIOUS = m.PREVIOUS = r.ROOT / BASE[:12]
TOOLS = {"u40", "u40.py", "u40-files", "u40-voice.js", "u40-test.mjs"}
SQL_FILE = u35.SQL_FILE
UNIT_TESTS, DB_TESTS = set(u39.UNIT_TESTS), set(u39.DB_TESTS)


def out(*args):
    p.out("U40", *args)


def failure_names(report):
    """TAP in isolated DB tests, Node's spec reporter in the private build."""
    seen = set()
    for line in report.splitlines():
        name = re.match(r"^\s*(?:not ok \d+ - |[✖×] )(.+)$", line)
        where = re.search(r"\b((?:src|tests|scripts)/[\w./()\[\]-]+:\d+(?::\d+)?)\b", line)
        if where:
            label = where.group(1)
        elif name and name.group(1) != "failing tests:":
            label = re.sub(r"\s*\([\d.]+ms\)$", "", name.group(1))
            # Never echo user data, assertions, HTTP messages or terminal codes.
            if re.search(r"[@=\x00-\x1f\x7f]|://|\w{40,}", label):
                continue
        else:
            continue
        label = label[:134]
        if label not in seen:
            yield label
            seen.add(label)
        if len(seen) >= 12:
            return


def diagnostics(log):
    if not log.is_file():
        return
    weekly.protected(log.parent)
    need(log.resolve() == log and log.stat().st_uid == 0 and not log.stat().st_mode & 0o022,
         "unsafe test report")
    for name in failure_names(log.read_text(errors="replace")):
        out("FAILED", name)


def stage_task(*args, **kwargs):
    # A failed stage has not yet been renamed to its permanent checkpoint.
    # Report names directly from its root-owned test output before unwinding.
    try:
        return uv.isolated(*args, **kwargs)
    except RuntimeError:
        if args[:4] == ("node", "--import", "tsx", "--test") and "out" in kwargs:
            stream = kwargs["out"]
            stream.flush()
            log = Path(stream.name)
            if log.name == "test.log" and log.parent.parent == r.BACKUPS:
                diagnostics(log)
        raise


def manifest(head, parent=BASE):
    if parent == BASE:
        r.git("merge-base", "--is-ancestor", u33.PUBLIC, BASE)
    r.git("merge-base", "--is-ancestor", parent, head)
    names = r.blob(head, "u40-files").decode().splitlines()
    files = set(names)
    need(names == sorted(files) and all(
        p.s.ALLOWED.fullmatch(name) and Path(name).as_posix() == name and ".." not in Path(name).parts
        and ".env" not in name and name not in r.HOST_OWNED and (
            name.startswith("src/") and name.endswith((".ts", ".tsx", ".mjs", ".mts", ".css")) or
            name.startswith("tests/") and name.endswith((".mts", ".ts", ".mjs", ".tsx"))
        ) for name in files), "invalid or unsorted u40-files")
    need(any(name.startswith("src/") for name in files)
         and any(name.startswith("tests/") and name.endswith((".test.mts", ".test.mjs", ".test.ts", ".test.tsx"))
                 for name in files),
         "missing research source or regression test")
    delta = set(r.git("diff", "--no-renames", "--name-only", "-z", parent, head).decode().split("\0")) - {""}
    need(delta == files | TOOLS, "unexpected diff " + str(sorted(delta ^ (files | TOOLS))))
    previous = set()
    for source in ("vr27-files", "uv-files", "u28-files", "u29-files", "u32-files", "u33-files", "u34-files", "u35-files", "u36-files", "u37-files", "u38-files", "u39-files"):
        previous.update(r.blob(head, source).decode().splitlines())
    for name in files | previous:
        if name.startswith("tests/") and name.endswith((".test.mts", ".test.mjs", ".test.ts", ".test.tsx")):
            if ".integration." in name or name in ("tests/strategy-council.test.mts", "tests/beta-auth.test.mts"):
                DB_TESTS.add(name)
            elif name not in DB_TESTS:
                UNIT_TESTS.add(name)
    need(not UNIT_TESTS & DB_TESTS, "test suites overlap")
    ms.FILES = files | vr.FIXTURES | {"scripts/public/google-privacy.mjs", "tests/short-study-fixture.ts",
                                      "tests/social-delivery-fixture.ts",
                                      "tests/social-connections-fixture.ts", "src/lib/auth/email-layout.ts",
                                      "src/lib/auth/email-artwork.ts", "src/lib/auth/email-messages.ts"}
    ms.TESTS, ms.DB_TESTS = UNIT_TESTS, DB_TESTS
    y.FILES = ms.FILES | UNIT_TESTS | DB_TESTS
    y.TOOLS = ms.PRIOR | ms.TOOLS | weekly.TOOLS | vr.TOOLS | uv.TOOLS | u28.TOOLS | u29.TOOLS | u33.u30.TOOLS | u33.TOOLS | u34.TOOLS | u35.TOOLS | u36.TOOLS | u37.TOOLS | u38.TOOLS | u39.TOOLS | TOOLS | {
        "u32", "u32.py", "u32-files", "brands.py", "ut27", "ut27.py", "ut27-files",
    }
    helpers = y.TOOLS | p.HELPERS | p.DEPLOY
    if parent != BASE:
        helpers = {name for name in helpers if name.endswith(".py")} | TOOLS
    for name in sorted(y.FILES | helpers):
        path = HERE.parent / name
        need(path.resolve() == path and path.is_file() and path.read_bytes() == r.blob(head, name),
             "source drift " + name)
    entries = r.git("ls-tree", "-r", "-z", head).split(b"\0")
    regular = {entry.split(b"\t", 1)[1] for entry in entries if entry.startswith(b"100644 blob ")}
    need(u34.AUTH_SQL.encode() in regular, "missing auth test migration")
    for name in sorted(y.FILES):
        need(name not in r.HOST_OWNED and name.encode() in regular, "source mode " + name)
    need(SQL_FILE.encode() in regular and "tests/paid-continuation.integration.test.mts" in DB_TESTS
         and "tests/cabinet-research-studio-ui.test.mts" in UNIT_TESTS
         and "tests/channel-research.test.mts" in UNIT_TESTS
         and {"tests/studio-meta.test.mts", "tests/studio-path.test.mts", "tests/studio-receipt.test.mts"} <= UNIT_TESTS
         and "tests/bog-plans.integration.test.mts" in DB_TESTS and "tests/bog-plans-ui.test.mts" in UNIT_TESTS,
         "missing regression coverage")
    out("MANIFEST_OK", head[:12], len(files), "CHANGED", len(y.FILES), "STAGED",
        len(UNIT_TESTS), "UNIT", len(DB_TESTS), "DB")


def check_stage(save, head, target, active):
    u35.check_stage(save, head, target, active)
    need((target / SQL_FILE).read_bytes() == r.blob(BASE, SQL_FILE), "u35 migration drift")


def seal(save, target, head, create=False):
    weekly.protected(save)
    proof = save / "u40-ready.json"
    record = dict(head=head, app=BASE, public=u33.PUBLIC, unit=sorted(UNIT_TESTS), database=sorted(DB_TESTS))
    for base, names in (
        (save, ("isolated.log", "test.log", "build.log")),
        (target, (SQL_FILE, ".next/BUILD_ID", ".next/server/app/cabinet/page.js",
                  ".next/server/app/cabinet/brand/route.js",
                  ".next/server/app/api/meta/trial/route.js", ".next/server/app/api/meta/callback/route.js",
                  ".next/server/app/sandbox/pay/route.js", ".next/server/app/payment/bog/[id]/route.js",
                  ".next/server/app/api/billing/bog/callback/route.js")),
    ):
        for name in names:
            path = base / name
            need(path.resolve() == path and path.is_file() and path.stat().st_uid == 0 and not path.stat().st_mode & 0o022,
                 "unsafe build receipt " + name)
            record[name] = hashlib.sha256(path.read_bytes()).hexdigest()
    if create:
        with proof.open("x") as stream:
            json.dump(record, stream, sort_keys=True)
            stream.flush()
            os.fsync(stream.fileno())
    need(proof.resolve() == proof and proof.is_file() and proof.stat().st_uid == 0 and
         not proof.stat().st_mode & 0o077 and json.loads(proof.read_text()) == record,
         "prepared test or build receipt changed")


# The launch field belongs to a static site. Preserve every file except
# the two launch pages and their existing cache-versioned client script.
SITE_PAGES = {"index.html", "social/index.html"}
SITE_SCRIPT = "assets/launch.js"


def launch_patch(root, head):
    original = (root / SITE_SCRIPT).read_bytes()
    new = original + b"\n;\n" + r.blob(head, "u40-voice.js")
    result = {SITE_SCRIPT: new}
    version = hashlib.sha256(new).hexdigest()[:12].encode()
    for name in SITE_PAGES:
        data = (root / name).read_bytes()
        need(data.count(b'id="launch-site"') == 1 and data.count(b'id="launch-field"') == 1,
             "launch controls changed")
        data, count = re.subn(rb'/assets/launch\.js\?v=[a-f0-9]{12}(?=")', b'/assets/launch.js?v=' + version, data)
        need(count == 1, "launch asset changed")
        result[name] = data
    return result


def site_check(head, change=None):
    from tempfile import mkdtemp
    import signal
    root = p.s.public_root()
    old = r.BACKUPS / ("unda-u30-" + u33.PUBLIC[:12])
    weekly.protected(old)
    prior = json.loads((old / "public.json").read_text())
    save = r.BACKUPS / ("unda-u40-site-" + head[:12])
    receipt = save / "public.json"
    if not os.path.lexists(receipt):
        u33.public_check()
        if change != "site":
            return
        save.mkdir(mode=0o700, exist_ok=True)
        weekly.protected(save)
        folder = Path(mkdtemp(prefix=".ms.", dir=root.parent))
        stage = folder / "site"
        try:
            r.run("cp", "-a", root, stage)
            need(p.s.files_of(stage) == prior["after"], "public copy drift")
            for name, content in launch_patch(root, head).items():
                file = stage / name
                need(file.resolve() == file and file.is_file() and file.stat().st_nlink == 1 and
                     not any(os.path.lexists(str(file) + ext) for ext in (".br", ".gz")), "unexpected launch asset")
                file.write_bytes(content)
            after = p.s.files_of(stage)
            need(prior["after"].keys() == after.keys() and
                 {k for k in after if prior["after"][k] != after[k]} == SITE_PAGES | {SITE_SCRIPT},
                 "unexpected public changes")
            temp = save / "stage.tmp"
            temp.write_text(json.dumps(dict(live=str(root), stage=str(stage), before=prior["after"], after=after), sort_keys=True))
            temp.replace(receipt)
        except BaseException:
            shutil.rmtree(folder, ignore_errors=True)
            raise
    weekly.protected(save)
    need(receipt.is_file() and receipt.resolve() == receipt and receipt.stat().st_uid == 0 and
         not receipt.stat().st_mode & 0o077, "unsafe site checkpoint")

    def verify(active):
        record = ms.verify_public(save, active)
        need(record["live"] == prior["live"] and record["before"] == prior["after"], "public baseline")
        a, b = (Path(record[k]) for k in (("stage", "live") if active else ("live", "stage")))
        expected = dict(prior["after"])
        for name, content in launch_patch(a, head).items():
            expected[name] = hashlib.sha256(content).hexdigest()
        need(record["after"] == expected, "unreviewed site change")
        asset = r.run("curl", "-q", "--noproxy", "*", "--resolve", "unda.pro:443:127.0.0.1",
                      "--max-time", "8", "-fsS", "https://unda.pro/" + SITE_SCRIPT)
        need(asset == (root / SITE_SCRIPT).read_bytes(), "stale public script")
        return record

    active = p.s.files_of(root) != prior["after"]
    record = verify(active)
    if change and (change == "site") != active:
        mask = signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGHUP, signal.SIGINT, signal.SIGTERM])
        try:
            p.s.exchange(record)
            try:
                verify(not active)
            except BaseException:
                p.s.exchange(record)
                verify(active)
                raise
            active = not active
        finally:
            signal.pthread_sigmask(signal.SIG_SETMASK, mask)
    if not active:
        u33.public_check()
    out("PUBLIC_VOICE_OK" if active else "PUBLIC_RESTORED")


def check_mic_policy():
    for host in ("app.unda.pro", "unda.pro"):
        headers = r.run("curl", "-q", "--noproxy", "*", "--resolve", host + ":443:127.0.0.1",
                        "--max-time", "8", "-sSI", "https://" + host + "/")
        blocked = any(re.search(rb"microphone\s*=\s*\(\s*\)|microphone\s+'none'", line.lower())
                      for line in headers.splitlines() if line.lower().startswith((b"permissions-policy:",b"feature-policy:")))
        out(host, "MIC_DISABLED_BY_HEADER" if blocked else "MIC_NO_HEADER_DENIAL")


def main(mode):
    need(mode in ("check", "t", "p", "s", "v", "d", "rollback", "c", "site", "unsitemic"), "action")
    head = r.git("rev-parse", "--verify", "HEAD").decode().strip()
    manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ("unda-u40-" + target.name)
    tests = r.BACKUPS / ("unda-u40-tests-" + target.name)
    ms.diagnostics = diagnostics
    if mode == "d":
        for directory, logs in ((tests, ("integration.log", "unit.log")), (save, ("test.log", "build.log"))):
            if directory.exists():
                weekly.protected(directory)
                for log in logs:
                    diagnostics(directory / log)
        return
    active = r.working(r.WEB)
    out(active.name, "->", target.name)
    need(active in (OLD, target) and target != OLD, "active release changed")
    baseline = r.BACKUPS / ("unda-u39-" + OLD.name)
    weekly.protected(baseline)
    need((baseline / "commit").read_text() == BASE, "baseline checkpoint")
    prior_proof = baseline / "u39-ready.json"
    need(prior_proof.resolve() == prior_proof and prior_proof.is_file()
         and prior_proof.stat().st_uid == 0 and not prior_proof.stat().st_mode & 0o077, "u39 receipt")
    prior = json.loads(prior_proof.read_text())
    need(prior["head"] == BASE and prior["app"] == u39.BASE and prior["public"] == u33.PUBLIC
         and set(prior["unit"]) <= UNIT_TESTS and set(prior["database"]) <= DB_TESTS
         and prior[".next/BUILD_ID"] == hashlib.sha256((OLD / ".next/BUILD_ID").read_bytes()).hexdigest(),
         "u39 build drift or dropped tests")
    if mode == "c":
        env = r.environment()
        out("CONFIG", json.dumps({"U40_LIVE": active == target, "CLOSED_BETA": env.get("UNDA_ACCESS_MODE") == "closed-beta",
                                  "BOG_READY": r.credentials(True), "MIGRATED": u35.migrated()}, sort_keys=True))
        return
    ms.out = y.out = rf.out = uv.out = u28.out = u34.out = out
    uv.check_app = check_stage
    ms.x.probes = y.x.probes = u34.anonymous_probes
    inherited_settings = ms.settings

    def settings():
        checked = inherited_settings()
        checked.update({k: v for k, v in r.environment().items()
                        if k.startswith(("BOG_", "ZERNIO_", "UNDA_BETA_", "UNDA_REVIEW_", "AUTH_EMAIL_", "SMTP_", "RESEND_"))})
        checked["_discount_checkpoint"] = u36.pricing_checkpoint()
        return checked

    ms.settings = settings
    previous = ms.settings()
    if mode != "rollback":
        need(r.credentials(True), "BOG not configured")
    p.timers(active)
    u28.baseline_database()
    need(u28.migrated(), "missing u28 migration")
    need(u35.migrated(), "missing u35 plan schema")
    out("PLAN_SCHEMA_OK")
    r.sql("""BEGIN READ ONLY;
        SELECT id,email,name,"emailVerified" FROM auth_user LIMIT 0;
        SELECT id,"userId","providerId","accountId",issuer,password,"updatedAt" FROM auth_account LIMIT 0;
        SELECT id,identifier,value,"expiresAt","createdAt" FROM auth_verification LIMIT 0;
        COMMIT;""")
    site_check(head)
    check_mic_policy()
    rf.worker(active)
    r.validate(OLD)
    ms.operator_check(active)
    u29.baseline_sources()
    need((OLD / SQL_FILE).read_bytes() == r.blob(BASE, SQL_FILE), "baseline plan schema drift")
    if active == target:
        check_stage(save, head, target, True)
        if mode == "rollback":
            # The old application already supports every billing path.
            # Restore only services and application code, never overwrite rows.
            seal(save, target, head)
            uv.idle()
            p.g.ready()
            u33.flows_idle()
            site_check(head, "unsitemic")
            uv.switch(save, head, target, False, previous)
            out("ROLLED_BACK", OLD.name, "APP_WORKERS_OK", "SCHEMA_RETAINED")
            return
        seal(save, target, head)
        uv.media_tools()
        u34.anonymous_probes(True)
        if mode in ("site", "unsitemic"):
            site_check(head, mode)
        out("VERIFIED", target.name, "APP_PUBLIC_BETA_WORKERS_OK")
        return
    need(mode not in ("rollback", "v", "site", "unsitemic"), "inactive patch")
    r.services(OLD)
    uv.media_tools()
    if mode in ("check", "s"):
        u34.anonymous_probes(True)
    out("PREFLIGHT_OK")
    if mode == "check":
        return
    tests.mkdir(mode=0o700, exist_ok=True)
    weekly.protected(tests)
    if mode == "t":
        u36.test_copy(head, tests, True)
        return
    fresh = not os.path.lexists(save)
    if fresh:
        need(not os.path.lexists(target), "missing checkpoint")
        u36.test_copy(head, tests, False)
        r.TESTS = sorted(UNIT_TESTS)
        try:
            r.app = stage_task
            r.stage(OLD, target, save, head, sorted(y.FILES), app_only=True)
        finally:
            r.app = uv.app
        m.snapshot_workers(save, target)
        weekly.protected(save)
        shutil.copyfile(tests / "integration.log", save / "isolated.log")
    check_stage(save, head, target, False)
    seal(save, target, head, fresh)
    out("PREPARED" if fresh else "VERIFIED_PREPARATION", target.name)
    if mode == "s":
        p.g.ready()
        uv.idle()
        u33.flows_idle()
        u35.backup(save)
        u29.baseline_sources()
        ms.operator_check(OLD)
        need(ms.settings() == previous and r.credentials(True) and u28.migrated() and u35.migrated(),
             "runtime drift")
        site_check(head)
        seal(save, target, head)
        u33.flows_idle()
        p.g.ready()
        need((target / SQL_FILE).read_bytes() == r.blob(head, SQL_FILE), "migration drift")
        need(ms.settings() == previous, "runtime drift before switch")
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
