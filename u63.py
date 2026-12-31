"""One responsible editor per team. App-only release, no schema migrations.

bash u63 manifest [local-parent]   verify the committed app-only diff
bash u63 c | check                 status or read-only preflight
bash u63 t | p                     isolated suites or private production build
bash u63 s | v | d | rollback      deploy, verify, diagnose or return to u62

bash u63 a                         count activity before Jan 12, 2027, Tbilisi time

Rollback restores the u62 application and retains all profile events.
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
spec = importlib.util.spec_from_file_location("studio_release", HERE.with_name("u62.py"))
u62 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(u62)
u61 = u62.u61
u60 = u61.u60
u59 = u60.u59
u58 = u59.u58
u57 = u58.u57
u56 = u57.u56
u55 = u56.u55
u54 = u55.u54
u53 = u54.u53
u52 = u53.u52
u51 = u52.u51
u50 = u51.u50
u49 = u50.u49
u48 = u49.u48
u47 = u48.u47
u46 = u47.u46
u45 = u46.u45
u44 = u45.u44
u43 = u44.u43
u42 = u43.u42
u41 = u42.u41
u40 = u41.u40
u39 = u40.u39
u38 = u39.u38
u37 = u38.u37
u36 = u37.u36
u35 = u36.u35
u34 = u35.u34
u33, u29, u28, uv = u34.u33, u34.u29, u34.u28, u34.uv
vr, weekly, ms, r, p, m, y, rf, need = uv.vr, uv.weekly, uv.ms, uv.r, uv.p, uv.m, uv.y, uv.rf, uv.need
BASE = u29.BASE = ms.BASE = rf.BASE = p.s.BASE = "1f3884112c54928f7c529020c036f07460e59022"
OLD = u29.OLD = u28.OLD = uv.OLD = ms.OLD = rf.OLD = y.OLD = ms.h.OLD = ms.b.n.PREVIOUS = m.PREVIOUS = r.ROOT / BASE[:12]
TOOLS = {"u63", "u63.py", "u63-files"}
SQL_FILE = u62.SQL_FILE
UNIT_TESTS, DB_TESTS = set(u62.UNIT_TESTS), set(u62.DB_TESTS)


def out(*args):
    p.out("U63", *args)


def test_copy(head, folder, full):
    # The private schema clone already contains the team table. Do not apply
    # or replay migrations in this application-only release.
    def require_existing():
        need(u62.migrated(), "missing baseline team schema")
        return True

    original = ms.SQL_FILE, ms.migrated, ms.prepare_public, r.app
    try:
        ms.SQL_FILE, ms.migrated, r.app = SQL_FILE, require_existing, uv.isolated
        ms.prepare_public = lambda save, target, dry=False: need(dry, "app only")
        ms.test_copy(head, folder, full)
    finally:
        ms.SQL_FILE, ms.migrated, ms.prepare_public, r.app = original


def activity():
    # This fixed, read-only report also works after the next release. No profile
    # values or account identifiers leave Postgres. Include members with zero runs.
    members = """materials business market buyer specialist brand independent growth strategy results
        editor creative facebook instagram linkedin photographer illustrator writer director edit art
        camera generation sound""".split()
    cutoff = "2027-01-12 00:00:00+04"
    rows = json.loads(r.sql(f"""BEGIN READ ONLY; SET LOCAL statement_timeout='15s';
        SELECT coalesce(json_object_agg(role_key, counts), '{{}}'::json)
        FROM (SELECT CASE WHEN member_id='review' THEN 'editor' ELSE member_id END AS role_key, ARRAY[
                count(*), count(*) FILTER (WHERE decision='edited'),
                count(*) FILTER (WHERE decision='edited' AND name IS DISTINCT FROM previous_name),
                count(*) FILTER (WHERE decision='edited' AND skills IS DISTINCT FROM previous_skills),
                count(*) FILTER (WHERE decision='unchanged'), count(*) FILTER (WHERE decision='rejected'),
                count(*) FILTER (WHERE decision='conflict')] AS counts
              FROM public.unda_team_profile_events WHERE created_at < TIMESTAMPTZ '{cutoff}'
              GROUP BY 1) AS activity;
        COMMIT;"""))
    need(isinstance(rows, dict) and set(rows) <= set(members) and
         all(isinstance(values, list) and len(values) == 7 and all(type(n) is int and n >= 0 for n in values)
             for values in rows.values()), "unexpected team aggregate")
    out("ACTIVITY_BEFORE", cutoff, "ALL_ACCOUNTS")
    out("EDITOR_INCLUDES_LEGACY_REVIEW", "COUNTED_ONCE_PER_RUN")
    out("MEMBER opportunities edits name_changes skills_changes unchanged rejected conflicts")
    for member in members:
        out(member, *rows.get(member, [0] * 7))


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
    names = r.blob(head, "u63-files").decode().splitlines()
    files = set(names)
    need(names == sorted(files) and all(
        p.s.ALLOWED.fullmatch(name) and Path(name).as_posix() == name and ".." not in Path(name).parts
        and ".env" not in name and name not in r.HOST_OWNED and (
            name.startswith("src/") and name.endswith((".ts", ".tsx", ".mjs", ".mts", ".css")) or
            name.startswith("tests/") and name.endswith((".mts", ".ts", ".mjs", ".tsx"))
        ) for name in files), "invalid or unsorted u63-files")
    need({"src/application/team/directory.ts", "src/application/team/member.ts", "tests/team-member.test.mts"} <= files
         and any(name.startswith("tests/") and name.endswith((".test.mts", ".test.mjs", ".test.ts", ".test.tsx"))
                 for name in files),
         "missing editor identity or regression test")
    delta = set(r.git("diff", "--no-renames", "--name-only", "-z", parent, head).decode().split("\0")) - {""}
    need(delta == files | TOOLS, "unexpected diff " + str(sorted(delta ^ (files | TOOLS))))
    previous = set()
    for source in ("vr27-files", "uv-files", "u28-files", "u29-files", "u32-files", "u33-files", "u34-files", "u35-files", "u36-files", "u37-files", "u38-files", "u39-files", "u40-files", "u41-files", "u42-files", "u43-files", "u44-files", "u45-files", "u46-files", "u47-files", "u48-files", "u49-files", "u50-files", "u51-files", "u52-files", "u53-files", "u54-files", "u55-files", "u56-files", "u57-files", "u58-files", "u59-files", "u60-files", "u61-files", "u62-files"):
        previous.update(r.blob(head, source).decode().splitlines())
    for name in files | previous:
        if name.startswith("tests/") and name.endswith((".test.mts", ".test.mjs", ".test.ts", ".test.tsx")):
            if ".integration." in name or name in ("tests/strategy-council.test.mts", "tests/beta-auth.test.mts"):
                DB_TESTS.add(name)
            elif name not in DB_TESTS:
                UNIT_TESTS.add(name)
    need(not UNIT_TESTS & DB_TESTS, "test suites overlap")
    ms.FILES = files | vr.FIXTURES | {"scripts/public/google-privacy.mjs", "tests/short-study-fixture.ts",
                                      "tests/publication-bundle-fixture.ts", "tests/weekly-preparation-fixture.ts",
                                      "tests/social-delivery-fixture.ts",
                                      "tests/social-connections-fixture.ts", "src/lib/auth/email-layout.ts",
                                      "src/lib/auth/email-artwork.ts", "src/lib/auth/email-messages.ts"}
    ms.TESTS, ms.DB_TESTS = UNIT_TESTS, DB_TESTS
    y.FILES = ms.FILES | UNIT_TESTS | DB_TESTS
    y.TOOLS = ms.PRIOR | ms.TOOLS | weekly.TOOLS | vr.TOOLS | uv.TOOLS | u28.TOOLS | u29.TOOLS | u33.u30.TOOLS | u33.TOOLS | u34.TOOLS | u35.TOOLS | u36.TOOLS | u37.TOOLS | u38.TOOLS | u39.TOOLS | u40.TOOLS | u41.TOOLS | u42.TOOLS | u43.TOOLS | u44.TOOLS | u45.TOOLS | u46.TOOLS | u47.TOOLS | u48.TOOLS | u49.TOOLS | u50.TOOLS | u51.TOOLS | u52.TOOLS | u53.TOOLS | u54.TOOLS | u55.TOOLS | u56.TOOLS | u57.TOOLS | u58.TOOLS | u59.TOOLS | u60.TOOLS | u61.TOOLS | u62.TOOLS | TOOLS | {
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
    u62.sql_source(head)
    need(SQL_FILE.encode() in regular and u35.SQL_FILE.encode() in regular
         and {"tests/team-member.test.mts", "tests/team-directory.test.mts"} <= UNIT_TESTS
         and "tests/team-profile.integration.test.mts" in DB_TESTS
         and "tests/paid-continuation.integration.test.mts" in DB_TESTS
         and "tests/cabinet-research-studio-ui.test.mts" in UNIT_TESTS
         and "tests/channel-research.test.mts" in UNIT_TESTS
         and {"tests/studio-meta.test.mts", "tests/studio-path.test.mts", "tests/studio-receipt.test.mts"} <= UNIT_TESTS
         and "tests/bog-plans.integration.test.mts" in DB_TESTS and "tests/bog-plans-ui.test.mts" in UNIT_TESTS,
         "missing regression coverage")
    out("MANIFEST_OK", head[:12], len(files), "CHANGED", len(y.FILES), "STAGED",
        len(UNIT_TESTS), "UNIT", len(DB_TESTS), "DB")


def check_stage(save, head, target, active):
    u62.check_stage(save, head, target, active)
    need((target / SQL_FILE).read_bytes() == r.blob(BASE, SQL_FILE), "team migration drift")


def seal(save, target, head, create=False):
    weekly.protected(save)
    proof = save / "u63-ready.json"
    record = dict(head=head, app=BASE, public=u33.PUBLIC, unit=sorted(UNIT_TESTS), database=sorted(DB_TESTS))
    for base, names in (
        (save, ("isolated.log", "test.log", "build.log")),
        (target, (u35.SQL_FILE, SQL_FILE, ".next/BUILD_ID", ".next/server/app/cabinet/page.js",
                  ".next/server/app/cabinet/brand/route.js", ".next/server/app/cabinet/experiment/route.js",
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



def main(mode):
    need(mode in ("check", "t", "p", "s", "v", "d", "rollback", "c", "a"), "action")
    if mode == "a":
        activity()
        return
    head = r.git("rev-parse", "--verify", "HEAD").decode().strip()
    manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ("unda-u63-" + target.name)
    tests = r.BACKUPS / ("unda-u63-tests-" + target.name)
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
    baseline = r.BACKUPS / ("unda-u62-" + OLD.name)
    weekly.protected(baseline)
    need((baseline / "commit").read_text() == BASE, "baseline checkpoint")
    prior_proof = baseline / "u62-ready.json"
    need(prior_proof.resolve() == prior_proof and prior_proof.is_file()
         and prior_proof.stat().st_uid == 0 and not prior_proof.stat().st_mode & 0o077, "u62 receipt")
    prior = json.loads(prior_proof.read_text())
    need(prior["head"] == BASE and prior["app"] == u62.BASE and prior["public"] == u33.PUBLIC
         and set(prior["unit"]) <= UNIT_TESTS and set(prior["database"]) <= DB_TESTS
         and prior[".next/BUILD_ID"] == hashlib.sha256((OLD / ".next/BUILD_ID").read_bytes()).hexdigest(),
         "u62 build drift or dropped tests")
    if mode == "c":
        env = r.environment()
        out("CONFIG", json.dumps({"U63_LIVE": active == target, "PROD_NODE":env.get("NODE_ENV")=="production", "CLOSED_BETA": env.get("UNDA_ACCESS_MODE") == "closed-beta",
                                  "BOG_READY": r.credentials(True), "PLAN_SCHEMA": u35.migrated(),
                                  "MIGRATED": u62.migrated()}, sort_keys=True))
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
    need(u62.migrated(), "missing u62 team schema")
    out("PLAN_SCHEMA_OK", "TEAM_SCHEMA_OK")
    r.sql("""BEGIN READ ONLY;
        SELECT id,email,name,"emailVerified" FROM auth_user LIMIT 0;
        SELECT id,"userId","providerId","accountId",issuer,password,"updatedAt" FROM auth_account LIMIT 0;
        SELECT id,identifier,value,"expiresAt","createdAt" FROM auth_verification LIMIT 0;
        COMMIT;""")
    u40.site_check(u41.BASE)
    rf.worker(active)
    r.validate(OLD)
    ms.operator_check(active)
    u29.baseline_sources()
    need((OLD / u35.SQL_FILE).read_bytes() == r.blob(BASE, u35.SQL_FILE), "baseline plan schema drift")
    need((OLD / SQL_FILE).read_bytes() == r.blob(BASE, SQL_FILE), "baseline team schema drift")
    if active == target:
        check_stage(save, head, target, True)
        if mode == "rollback":
            # Never strand credit reservations by returning to a version
            # that does not understand orders in progress.
            r.sql("""DO $$ BEGIN IF EXISTS(SELECT 1 FROM weekly_planning_events
               WHERE kind='studio-order' AND payload->>'state'='working') THEN
               RAISE EXCEPTION 'Private production still active'; END IF; END $$;""")
            # Restore only services and application code, never overwrite rows.
            seal(save, target, head)
            uv.idle()
            p.g.ready()
            u33.flows_idle()
            uv.switch(save, head, target, False, previous)
            out("ROLLED_BACK", OLD.name, "APP_WORKERS_OK", "SCHEMA_RETAINED")
            return
        seal(save, target, head)
        uv.media_tools()
        u34.anonymous_probes(True)
        out("VERIFIED", target.name, "APP_PUBLIC_BETA_WORKERS_OK")
        return
    need(mode not in ("rollback", "v"), "inactive patch")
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
        test_copy(head, tests, True)
        return
    fresh = not os.path.lexists(save)
    if fresh:
        need(not os.path.lexists(target), "missing checkpoint")
        test_copy(head, tests, False)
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
        u62.backup(save, True)
        u29.baseline_sources()
        ms.operator_check(OLD)
        need(ms.settings() == previous and r.credentials(True) and u28.migrated() and u35.migrated()
             and u62.migrated(),
             "runtime drift")
        u40.site_check(u41.BASE)
        seal(save, target, head)
        u33.flows_idle()
        p.g.ready()
        need((target / SQL_FILE).read_bytes() == r.blob(head, SQL_FILE), "migration drift")
        need(ms.settings() == previous, "runtime drift before switch")
        need(u62.migrated(), "team schema drift before switch")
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
