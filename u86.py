"""Channel authors for regular feeds on u85. Application and workers only.
bash u86 manifest | check | t | p | s | v | d | rollback | i (private status)
No database schema, public site, account or publishing changes.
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
spec = importlib.util.spec_from_file_location("feed_release", HERE.with_name("u85.py"))
u85 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(u85)
u84 = u85.u84
u83 = u84.u83
u82 = u83.u82
u81 = u82.u81
u80 = u81.u80
u79 = u80.u79
u77, u71, u69, u68, u67, vr = u79.u77, u79.u71, u79.u69, u79.u68, u79.u67, u79.vr
u64, u62, u36, u35, u34, u33 = u79.u64, u79.u62, u79.u36, u79.u35, u79.u34, u79.u33
u29, u28, uv, weekly, ms = u79.u29, u79.u28, u79.uv, u79.weekly, u79.ms
r, p, m, y, rf, need = ms.r, ms.p, ms.m, ms.y, ms.rf, ms.need
BASE = u29.BASE = ms.BASE = rf.BASE = p.s.BASE = "60f98f0656aadd34ce04a5a2a2fb08accbaa00eb"
OLD = u29.OLD = u28.OLD = uv.OLD = ms.OLD = rf.OLD = y.OLD = ms.h.OLD = ms.b.n.PREVIOUS = m.PREVIOUS = r.ROOT / BASE[:12]
TOOLS = {"u86", "u86.py", "u86-files"}
SOURCE_SHA256 = "e9f69d1164a2eaee0099be7291300f7ca5b2a7efa2c734c0df6508bed76c1fad"
UNCHANGED = u81.UNCHANGED
PRIOR = r.BACKUPS / ("unda-u85-" + OLD.name)
PAGES = u80.PAGES
still_current, diagnostics = u79.still_current, u79.diagnostics


def out(*args):
    p.out("U86", *args)


def manifest(head, parent=BASE):
    if parent == BASE:
        r.git("merge-base", "--is-ancestor", u33.PUBLIC, BASE)
    parent = r.git("rev-parse", "--verify", parent + "^{commit}").decode().strip()
    need(r.git("rev-list", "--parents", "-n", "1", head).decode().split() == [head, parent], "unexpected release parent")
    names = r.blob(head, "u86-files").decode().splitlines()
    need(names == sorted(set(names)) and all(
        re.fullmatch(r"(?:src/(?:blueprints/social|application/(?:weekly-planning|team)|lib/brand|infrastructure/(?:postgres|models)|app/cabinet|worker)/[a-z0-9/-]+\.(?:ts|mts|tsx)|tests/[a-z0-9.-]+\.test\.mts)", n)
        for n in names), "unexpected regular feed sources")
    reviewed = hashlib.sha256()
    for name in names:
        reviewed.update(name.encode() + b"\0" + hashlib.sha256(r.blob(head, name)).digest())
    need(reviewed.hexdigest() == SOURCE_SHA256, "unreviewed source contents")
    files = set(names)
    delta = set(r.git("diff", "--no-renames", "--name-only", "-z", parent, head).decode().split("\0")) - {""}
    need(delta == files | TOOLS, "unexpected diff " + str(sorted(delta ^ (files | TOOLS))))
    previous = set()
    for source in ("vr27-files", "uv-files", "u28-files", "u29-files", *(f"u{i}-files" for i in range(32, 86))):
        previous.update(r.blob(head, source).decode().splitlines())
    for name in previous:
        if name.startswith("tests/") and name.endswith((".test.mts", ".test.mjs", ".test.ts", ".test.tsx")):
            if ".integration." in name or name in ("tests/strategy-council.test.mts", "tests/beta-auth.test.mts"):
                u79.DB_TESTS.add(name)
            elif name not in u79.DB_TESTS:
                u79.UNIT_TESTS.add(name)
    u79.DB_TESTS.add("tests/facebook-store.integration.test.mts")
    need((len(u79.UNIT_TESTS),len(u79.DB_TESTS)) == (149,49), "u85 suite drift")
    UNIT_TESTS, DB_TESTS = set(u79.UNIT_TESTS), set(u79.DB_TESTS)
    for n in files:
        if n.startswith("tests/"):
            (DB_TESTS if ".integration." in n or n in DB_TESTS else UNIT_TESTS).add(n)
    need(not UNIT_TESTS & DB_TESTS, "test suites overlap")
    ms.FILES = files | vr.FIXTURES | {
        "tests/channel-study-fixture.ts", "scripts/public/google-privacy.mjs", "tests/short-study-fixture.ts",
        "tests/publication-bundle-fixture.ts", "tests/weekly-preparation-fixture.ts",
        "tests/social-delivery-fixture.ts", "tests/social-connections-fixture.ts",
        "src/lib/auth/email-layout.ts", "src/lib/auth/email-artwork.ts", "src/lib/auth/email-messages.ts",
        "scripts/public/analytics.mjs",
    }
    ms.TESTS, ms.DB_TESTS = UNIT_TESTS, DB_TESTS
    y.FILES = ms.FILES | UNIT_TESTS | DB_TESTS
    y.TOOLS = ms.PRIOR | ms.TOOLS | weekly.TOOLS | vr.TOOLS | uv.TOOLS | u28.TOOLS | u29.TOOLS | u33.u30.TOOLS | u80.TOOLS | u81.TOOLS | u82.TOOLS | u83.TOOLS | u84.TOOLS | u85.TOOLS | TOOLS | {
        "u32", "u32.py", "u32-files", "brands.py", "ut27", "ut27.py", "ut27-files",
    }
    for number in range(33, 80):
        prior = u79 if number == 79 else getattr(u79 if number >= 67 else u67, "u" + str(number))
        y.TOOLS.update(prior.TOOLS)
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
    for name in sorted(y.FILES | TOOLS):
        need(name not in r.HOST_OWNED and name.encode() in regular, "source mode " + name)
    u62.sql_source(head)
    u64.migration_sql(head)
    u68.migration_sql(head)
    u71.migration_sql(head)
    u77.migration_sql(head)
    need({"tests/facebook-flow.test.mts", "tests/facebook-provider.test.mts", "tests/instagram.test.mts",
          "tests/facebook-view.test.mts"} <= UNIT_TESTS
         and {"tests/facebook-store.integration.test.mts", "tests/channel-store.integration.test.mts",
              "tests/channel-flow.integration.test.mts"} <= DB_TESTS, "missing Meta connection regressions")
    need({"tests/ad-flow.test.mts", "tests/ad-connection-ui.test.mts", "tests/meta-ad-accounts.test.mts"} <= UNIT_TESTS
         and "tests/ad-attempts.integration.test.mts" in DB_TESTS, "missing ad account tests")
    need({"tests/meta-audience-research.test.mts", "tests/growth-audience.test.mts",
          "tests/technical-comparison.test.mts"} <= UNIT_TESTS
         and "tests/growth-audience.integration.test.mts" in DB_TESTS, "missing audience research tests")
    need({"tests/credit-controls.test.mts", "tests/bog-plans-ui.test.mts", "tests/payments.test.mts",
          "tests/public-billing-live.test.mjs"} <= UNIT_TESTS
         and {"tests/personal-offers.integration.test.mts", "tests/bog-plans.integration.test.mts",
              "tests/payments.integration.test.mts", "tests/live-credits.integration.test.mts"} <= DB_TESTS,
         "missing billing regression coverage")
    need("tests/editor-dialogue.test.mts" in UNIT_TESTS and
         "tests/editor-question-context.test.mts" in UNIT_TESTS, "missing editor regressions")
    out("MANIFEST_OK", head[:12], len(files), "CHANGED", len(y.FILES), "STAGED",
        len(UNIT_TESTS), "UNIT", len(DB_TESTS), "DB")


def test_copy(head, folder, full):
    # Use u77's existing schema and only rehearse migrations on disposable data.
    original = ms.SQL_FILE, ms.migrated, ms.migration_sql, r.app
    try:
        ms.SQL_FILE, ms.migrated, r.app = u77.SQL_FILE, u77.migrated, uv.isolated
        ms.migration_sql = lambda commit: u77.migration_sql(commit, rehearsal=True)
        ms.test_copy(head, folder, full)
    finally:
        ms.SQL_FILE, ms.migrated, ms.migration_sql, r.app = original


def baseline(head):
    weekly.protected(PRIOR)
    need((PRIOR / "commit").read_text() == BASE, "u85 checkpoint")
    original = ms.TESTS, ms.DB_TESTS, ms.FILES
    fixtures = ms.FILES - set(r.blob(head, "u86-files").decode().splitlines())
    try:
        ms.TESTS, ms.DB_TESTS = u79.UNIT_TESTS, u79.DB_TESTS
        ms.FILES = fixtures | set(r.blob(BASE, "u85-files").decode().splitlines())
        u85.seal(PRIOR, OLD, BASE)
    finally:
        ms.TESTS, ms.DB_TESTS, ms.FILES = original
    ms.verify_public(u81.PRIOR, True)
    u29.baseline_sources()
    for name in UNCHANGED:
        need((OLD / name).read_bytes() == r.blob(BASE, name), "baseline drift " + name)


def check_switched(save, head, target, active):
    check_stage(save, head, target, active)
    ms.verify_public(u81.PRIOR, True)


def check_stage(save, head, target, active):
    u62.check_stage(save, head, target, active)
    for name in UNCHANGED:
        need((target / name).read_bytes() == (OLD / name).read_bytes() == r.blob(head, name), "stage drift " + name)
    need(u64.migrated() and u68.migrated() and u77.migrated(), "context, payment or audience schema drift")


def seal(save, target, head, create=False):
    weekly.protected(save)
    proof = save / "u86-ready.json"
    record = dict(head=head, app=BASE, public=u81.BASE, unit=sorted(ms.TESTS), database=sorted(ms.DB_TESTS))
    for base, names in (
        (save, ("isolated.log", "test.log", "build.log")),
        (PRIOR, ("u85-ready.json",)),
        (target, (*sorted(ms.FILES | UNCHANGED), ".next/BUILD_ID", ".next/server/app/cabinet/page.js",
                  *(f".next/server/app/(policies)/{slug}/page.js" for slug in PAGES),
                  ".next/server/app/api/meta/trial/route.js", ".next/server/app/api/meta/callback/route.js",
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


# Use the same closed-beta identity as the existing studio; no server identity in release data.
def pilot_brand():
    source = r.blob(BASE, "src/infrastructure/postgres/studio-fresh.ts").decode()
    brand, = re.findall(r'^export const freshBrand="(brand:[a-f0-9-]{36})"$', source, re.M)
    return brand


def pilot_state():
    brand = pilot_brand()
    result = r.sql(f"""BEGIN READ ONLY;
        SELECT r.week_start, r.version, r.status, r.step, coalesce(p.status,'none'), coalesce(p.step,'none'),
          p.approved_at IS NULL, NOT EXISTS (SELECT 1 FROM weekly_post_assets WHERE run_id=r.id),
          NOT EXISTS (SELECT 1 FROM social_publication_inputs WHERE source_weekly_run_id=r.id),
          NOT EXISTS (SELECT 1 FROM weekly_video_production WHERE run_id=r.id),
          NOT EXISTS (SELECT 1 FROM weekly_planning_events e WHERE e.run_id=r.id AND e.kind='studio-order'),
          coalesce(p.payload#>>'{{editorial,authorWeek,version}}','-'),
          coalesce(jsonb_array_length(p.payload#>'{{outline,posts}}'),0),
          (SELECT count(*) FROM weekly_planning_model_runs a WHERE a.run_id=r.id AND a.step LIKE 'author_week_%'),
          (SELECT count(*) FROM weekly_planning_model_runs a WHERE a.run_id=r.id AND a.step LIKE 'author_week_%' AND a.model LIKE '%astra%')
        FROM weekly_planning_runs r JOIN brands b ON b.id=r.brand_id
        JOIN workspaces w ON w.id=b.workspace_id AND w.owner_user_id=r.owner_user_id
        JOIN brand_profiles bp ON bp.brand_id=b.id AND NOT bp.archived
        LEFT JOIN weekly_post_batches p ON p.run_id=r.id
        WHERE b.id='{brand}' AND lower(split_part(split_part(bp.website,'://',2),'/',1)) IN ('rodo.ge','www.rodo.ge')
          AND r.week_start=date_trunc('week',now() AT TIME ZONE 'Asia/Tbilisi')::date
          AND r.status NOT IN ('superseded','changesRequested')
        ORDER BY r.version DESC LIMIT 1;
        COMMIT;""").split('|')
    need(len(result)==15 and all(re.fullmatch('[A-Za-z0-9_-]{1,32}',s) for s in result), "check selected brand and week")
    out("WEEK", *result[:6], "DRAFT_ONLY" if result[6:11]==['t']*5 else "CHECK_ORDER", "AUTHORS",result[11],"ITEMS",result[12],"CALLS",result[13],"ASTRA",result[14])
    return result


def feature(on):
    filename = r.WEB.with_name(r.WEB.name+".d") / "86-channel-authors.conf"
    need(filename.parent.resolve()==filename.parent and filename.parent.is_dir() and
         filename.parent.stat().st_uid==0 and not filename.parent.stat().st_mode & 0o022, "unexpected service directory")
    data = ("[Service]\nEnvironment=UNDA_REGULAR_FEED_MODEL=author-week\n"
            "Environment=UNDA_AUTHOR_WEEK_BRAND_ID="+pilot_brand()+"\n").encode()
    if os.path.lexists(filename):
        need(filename.resolve()==filename and filename.is_file() and filename.stat().st_uid==0 and
             not filename.stat().st_mode & 0o022 and filename.read_bytes()==data, "unexpected feature file")
        if not on:
            filename.unlink()
    elif on:
        with filename.open("xb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())


def verify_pilot():
    env = r.environment()
    need(env.get("UNDA_REGULAR_FEED_MODEL")=="author-week" and env.get("UNDA_AUTHOR_WEEK_BRAND_ID")==pilot_brand(),
         "wrong active feed scope")
    need(env.get("SOCIAL_PUBLISHING_ENABLED","false")=="false", "unexpected publishing mode")
    out("SINGLE_BRAND_OK", "PUBLISHING_OFF")


def install_feature(save, head, target, forward, previous):
    # Install alongside the web release and remove again on any automatic restoration.
    original = ms.b.restart
    def restart(checkpoint, folder, going_live):
        feature(going_live)
        original(checkpoint, folder, going_live)
        if going_live:
            verify_pilot()
    ms.b.restart = restart
    try:
        uv.switch(save, head, target, forward, previous)
    finally:
        ms.b.restart = original


def main(mode):
    need(mode in ("check", "t", "p", "s", "v", "d", "rollback", "c", "i"), "action")
    head = r.git("rev-parse", "--verify", "HEAD").decode().strip()
    manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ("unda-u86-" + target.name)
    tests = r.BACKUPS / ("unda-u86-tests-" + target.name)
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
    need(u62.migrated() and u64.migrated() and u68.migrated() and u77.migrated(), "missing baseline schema")
    if mode == "i":
        if active == target:
            verify_pilot()
        pilot_state()
        return
    if mode == "c":
        out("CONFIG", json.dumps({"U86_LIVE": active == target, "DISK_MB":
            min(shutil.disk_usage(r.ROOT).free, shutil.disk_usage(r.BACKUPS).free) // (1024**2)}))
        return
    ms.out = y.out = rf.out = uv.out = u28.out = u34.out = u67.out = out
    uv.check_app = check_switched
    ms.x.probes = y.x.probes = u34.anonymous_probes
    inherited_settings = ms.settings

    def settings():
        checked = inherited_settings()
        checked.update({k: v for k, v in r.environment().items()
                        if k.startswith(("NODE_ENV", "BETTER_AUTH_URL", "UNDA_PAYMENT_", "UNDA_TEAM_CACHE", "BOG_",
                                         "ZERNIO_", "UNDA_BETA_", "UNDA_REVIEW_", "AUTH_EMAIL_", "SMTP_", "RESEND_"))})
        checked["_discount_checkpoint"] = u36.pricing_checkpoint()
        return checked

    ms.settings = settings
    previous = ms.settings()
    if mode != "rollback":
        env = r.environment()
        need(all(env.get(k, "").strip().lower() != "false" for k in ("SOCIAL_CREATIVE_ENABLED", "SOCIAL_CREATIVE_TEAM_ENABLED"))
             and env.get("UNDA_REGULAR_FEED_MODEL") != "legacy", "feed pilot inactive")
        need(u68.live_config(previous) and r.credentials(True), "unexpected live checkout configuration")
    p.timers(active)
    u28.baseline_database()
    need(u28.migrated() and u35.migrated(), "missing plan schema")
    out("BASELINE_SCHEMA_OK", "PAYMENT_SCHEMA_OK", "AD_SCHEMA_OK")
    rf.worker(active)
    r.validate(OLD)
    ms.operator_check(active)
    baseline(head)
    if active == target:
        check_stage(save, head, target, True)
        seal(save, target, head)
        ms.verify_public(u81.PRIOR, True)
        if mode == "rollback":
            r.sql("""DO $$ BEGIN IF EXISTS(SELECT 1 FROM weekly_planning_events
               WHERE kind='studio-order' AND payload->>'state'='working') THEN
               RAISE EXCEPTION 'Private production still active'; END IF; END $$;""")
            p.g.ready()
            u33.flows_idle()
            need(ms.settings() == previous, "runtime drift before rollback")
            u68.checkout_idle()
            still_current(head, target)
            rf.idle = u68.checkout_idle
            install_feature(save, head, target, False, previous)
            out("ROLLED_BACK", OLD.name, "APP_WORKERS_PUBLIC_OK", "SCHEMA_RETAINED")
            return
        uv.media_tools()
        u34.anonymous_probes(True)
        verify_pilot()
        out("VERIFIED", target.name, "FEED_OK", "APP_PUBLIC_BETA_WORKERS_OK")
        return
    need(mode not in ("rollback", "v"), "inactive patch")
    r.services(OLD)
    uv.media_tools()
    if mode in ("check", "s"):
        u34.anonymous_probes(True)
    pilot_state()
    out("PREFLIGHT_OK", "LIVE_BOG_POLICY_READY")
    if mode == "check":
        return
    if mode == "t" or not os.path.lexists(save):
        need(min(shutil.disk_usage(r.ROOT).free, shutil.disk_usage(r.BACKUPS).free) > 3 * 1024 ** 3,
             "less than 3 GB free")
    tests.mkdir(mode=0o700, exist_ok=True)
    weekly.protected(tests)
    if mode == "t":
        test_copy(head, tests, True)
        return
    fresh = not os.path.lexists(save)
    if fresh:
        need(not os.path.lexists(target), "missing checkpoint")
        test_copy(head, tests, False)
        r.TESTS = sorted(ms.TESTS)
        try:
            r.app = u67.stage_task
            r.stage(OLD, target, save, head, sorted(y.FILES), app_only=True)
        finally:
            r.app = uv.app
        m.snapshot_workers(save, target)
        weekly.protected(save)
        shutil.copyfile(tests / "integration.log", save / "isolated.log")
    check_stage(save, head, target, False)
    seal(save, target, head, fresh)
    ms.verify_public(u81.PRIOR, True)
    out("PREPARED" if fresh else "VERIFIED_PREPARATION", target.name)
    if mode == "s":
        p.g.ready()
        uv.idle()
        u33.flows_idle()
        still_current(head, OLD)
        earlier = set(save.glob("database.*/unda.dump"))
        u71.backup(save, True)
        checkpoint, = set(save.glob("database.*/unda.dump")) - earlier
        tables = r.run("pg_restore","-l",checkpoint)
        for name in ("weekly_planning_runs","weekly_post_batches","weekly_planning_events","social_strategies","weekly_briefs"):
            need(("TABLE DATA public "+name+" ").encode() in tables, "missing draft restore data")
        r.run("pg_restore", "--data-only", "-t", "weekly_planning_runs", "-t", "weekly_post_batches", "-t", "weekly_planning_events", "-f", "/dev/null", checkpoint, timeout=180)
        out("BACKUP_OK", "DRAFT_ARCHIVE_READ_OK")
        baseline(head)
        ms.operator_check(OLD)
        need(ms.settings() == previous and r.credentials(True) and u28.migrated() and u35.migrated()
             and u62.migrated() and u64.migrated(), "runtime drift")
        seal(save, target, head)
        ms.verify_public(u81.PRIOR, True)
        u33.flows_idle()
        p.g.ready()
        need(ms.settings() == previous and u68.migrated() and u77.migrated(), "drift before switch")
        still_current(head, OLD)
        out("SCHEMA_OK", "0066-0070", "UNCHANGED")
        rf.idle = uv.idle
        install_feature(save, head, target, True, previous)
        pilot_state()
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
