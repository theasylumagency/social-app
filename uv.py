"""Private video upload, review and delivery for the existing closed beta.

bash uv manifest [equivalent-local-ancestor]   check a committed checkout offline
bash uv check                                  read-only host preflight
bash uv t                                      isolated database and unit tests
bash uv p                                      tests and private production build
bash uv s                                      prepare, back up, migrate and switch
bash uv v                                      verify app, schema and workers
bash uv d                                      limited synthetic test diagnostics
bash uv rollback                               restore previous app and workers

Only the reviewed application files are installed. Keep the host overlays,
credentials, public site and existing service definitions. Rollback preserves
uploads, publishing receipts and both migrations. No media tool installation.
"""
import fcntl
import importlib.util
import os
from pathlib import Path
import re
import resource
import signal
import socket
import sys

HERE = Path(__file__).resolve()
spec = importlib.util.spec_from_file_location("video_release", HERE.with_name("vr27.py"))
vr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(vr)
weekly, ms, r, p, m, y, rf, need = vr.weekly, vr.ms, vr.r, vr.p, vr.m, vr.y, vr.rf, vr.need
BASE = ms.BASE = rf.BASE = p.s.BASE = "6360a47b4ac8ccc87111a6dce8564f3b9f8a8342"
BASE_TREE = "376e3b50ee3cdd3fa390036caa1508af98291bb0"
OLD = ms.OLD = rf.OLD = y.OLD = ms.h.OLD = ms.b.n.PREVIOUS = m.PREVIOUS = r.ROOT / BASE[:12]
TOOLS = {"uv", "uv.py", "uv-files"}
MIGRATIONS = ("0057_brand_videos.sql", "0058_original_delivery.sql")
SQL_FILES = {"db/migrations/" + name for name in MIGRATIONS}
REQUIRED = SQL_FILES | {
    vr.WORKER, "src/instrumentation.ts", "src/worker/originals.ts", "src/app/cabinet/original-videos.tsx",
    "src/infrastructure/omni/original-video.ts", "src/infrastructure/postgres/original-store.ts",
    "src/infrastructure/web/original-schedule.ts", "src/infrastructure/postgres/channel-store.ts",
    "tests/original-video.test.mts",
}
UNIT_TESTS = set(vr.UNIT_TESTS)
DB_TESTS = set(vr.DB_TESTS)


def out(*args):
    p.out("UV", *args)


def sql_sources(head):
    # All SQL is read from the same frozen commit used to stage the app.
    for name in MIGRATIONS:
        source = r.blob(head, "db/migrations/" + name).decode()
        need(source.strip() and not re.search(r"(?im)^\s*(?:\\|BEGIN\s*;|COMMIT\s*;|ROLLBACK\s*;)", source),
             "migration must run inside one transaction " + name)
        yield name, source


def manifest(head, parent=BASE):
    need(r.git("rev-parse", "--verify", parent + "^{tree}").decode().strip() == BASE_TREE, "wrong base tree")
    r.git("merge-base", "--is-ancestor", parent, head)
    names = r.blob(head, "uv-files").decode().splitlines()
    files = set(names)
    need(names == sorted(files) and all(
        p.s.ALLOWED.fullmatch(name) and (name.startswith(("src/", "tests/")) or name in SQL_FILES or name == vr.WORKER)
        and Path(name).as_posix() == name and ".." not in Path(name).parts and ".env" not in name
        and name not in r.HOST_OWNED for name in files), "invalid or unsorted file list")
    need(REQUIRED <= files, "incomplete upload release " + str(sorted(REQUIRED - files)))
    delta = set(r.git("diff", "--no-renames", "--name-only", "-z", parent, head).decode().split("\0")) - {""}
    need(delta == files | TOOLS, "unexpected diff " + str(sorted(delta ^ (files | TOOLS))))
    # Include the previous video's regression suites as well as all new tests.
    for name in files | set(r.blob(head, "vr27-files").decode().splitlines()):
        if name.startswith("tests/") and name.endswith((".test.mts", ".test.mjs")):
            if ".integration." in name:
                DB_TESTS.add(name)
            elif name not in DB_TESTS:
                UNIT_TESTS.add(name)
    need(not UNIT_TESTS & DB_TESTS, "test suites overlap")
    ms.FILES = files | vr.FIXTURES
    ms.TESTS, ms.DB_TESTS = UNIT_TESTS, DB_TESTS
    y.FILES = ms.FILES | UNIT_TESTS | DB_TESTS
    y.TOOLS = ms.PRIOR | ms.TOOLS | weekly.TOOLS | vr.TOOLS | TOOLS | {"brands.py", "ut27", "ut27.py", "ut27-files"}
    for name in y.FILES | y.TOOLS | p.HELPERS | p.DEPLOY:
        path = HERE.parent / name
        need(path.resolve() == path and path.is_file() and path.read_bytes() == r.blob(head, name),
             "source drift " + name)
    for name in y.FILES:
        need(name not in r.HOST_OWNED and
             r.git("--literal-pathspecs", "ls-tree", head, "--", name).startswith(b"100644 blob "),
             "source mode " + name)
    list(sql_sources(head))
    out("MANIFEST_OK", head[:12], len(files), "CHANGED", len(y.FILES), "STAGED",
        len(UNIT_TESTS), "UNIT", len(DB_TESTS), "DB")


LEDGER = """SELECT name FROM public.schema_migrations
    WHERE name ~ '^[0-9]{4}' AND left(name,4) >= '0057' ORDER BY name"""
UNMIGRATED = """to_regclass('public.brand_videos') IS NULL AND
    to_regclass('public.brand_video_uploads') IS NULL AND to_regclass('public.brand_video_chunks') IS NULL AND
    to_regclass('public.direct_channel_reservation') IS NULL AND to_regclass('public.direct_channel_due') IS NULL AND
    NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='public.direct_channel_jobs'::regclass
        AND NOT attisdropped AND attname IN ('source_video','ai_generated','scheduled_at','schedule_revision','next_check_at')) AND
    (SELECT count(*) FROM pg_constraint WHERE conrelid='public.direct_channel_jobs'::regclass
        AND contype='c' AND convalidated AND pg_get_constraintdef(oid) LIKE '%source_reel%')=1"""
MIGRATED = """(SELECT count(*) FROM pg_tables WHERE schemaname='public' AND
        tablename IN ('brand_videos','brand_video_uploads','brand_video_chunks'))=3 AND
    (SELECT count(*) FROM pg_attribute WHERE attrelid='public.direct_channel_jobs'::regclass AND NOT attisdropped AND
        ((attname IN ('source_video','schedule_revision') AND atttypid='uuid'::regtype)
         OR (attname='ai_generated' AND atttypid='boolean'::regtype AND attnotnull)
         OR (attname IN ('scheduled_at','next_check_at') AND atttypid='timestamptz'::regtype)))=5 AND
    (SELECT count(*) FROM pg_constraint WHERE conrelid='public.direct_channel_jobs'::regclass
        AND contype='c' AND convalidated AND conname IN ('direct_channel_source','direct_channel_scheduled_original'))=2 AND
    EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.direct_channel_jobs'::regclass
        AND contype='f' AND convalidated AND confrelid=to_regclass('public.brand_videos')) AND
    (SELECT count(*) FROM pg_index WHERE indisvalid AND (indexrelid,indrelid) IN (
        (to_regclass('public.brand_video_gallery'),to_regclass('public.brand_videos')),
        (to_regclass('public.brand_video_pending'),to_regclass('public.brand_video_uploads')),
        (to_regclass('public.direct_channel_due'),'public.direct_channel_jobs'::regclass)))=3 AND
    EXISTS (SELECT 1 FROM pg_index WHERE indexrelid=to_regclass('public.direct_channel_reservation')
        AND indrelid='public.direct_channel_jobs'::regclass AND indisunique AND indisvalid) AND
    (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled IN ('O','A') AND (tgrelid,tgname) IN (
        (to_regclass('public.brand_videos'),'brand_movie_frozen'),
        ('public.facebook_spaces'::regclass,'original_disconnect_fb'),
        ('public.ig_trial_connections'::regclass,'original_disconnect_ig')))=3"""
COLUMNS = """SELECT id,owner_id,brand_id,title,content,seconds,audio,ai_generated,rights_confirmed_at,analysis,
    analysis_state,review_context,review_consent_at,analysis_updated_at FROM public.brand_videos LIMIT 0;
    SELECT id,owner_id,brand_id,title,ai_generated,size_bytes,received,state,created_at,updated_at
    FROM public.brand_video_uploads LIMIT 0;
    SELECT upload_id,part,content FROM public.brand_video_chunks LIMIT 0;"""


def migrated():
    versions = r.sql(LEDGER + ";").splitlines()
    need(versions in ([], list(MIGRATIONS)), "partial or conflicting upload migrations")
    need(r.sql("SELECT " + (MIGRATED if versions else UNMIGRATED) + ";") == "t", "upload schema drift")
    if versions:
        r.sql("BEGIN READ ONLY; " + COLUMNS + " COMMIT;")
    return bool(versions)


def migration_sql(head):
    # The schema-only rehearsal has no migration ledger rows. Validate the
    # actual baseline structures in both databases before applying either file.
    statements = [
        "BEGIN; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='120s'; SET LOCAL search_path=public;",
        "LOCK TABLE schema_migrations IN SHARE ROW EXCLUSIVE MODE;",
        "LOCK TABLE direct_channel_jobs IN ACCESS EXCLUSIVE MODE;",
        f"DO $$ BEGIN IF EXISTS ({LEDGER}) OR NOT ({UNMIGRATED}) OR NOT ({vr.MIGRATED}) "
        f"OR ({weekly.shape(weekly.NEW_EXPR)}) <> 2 THEN RAISE EXCEPTION 'unexpected base schema'; END IF; END $$;",
    ]
    for name, source in sql_sources(head):
        statements.extend([source, f"INSERT INTO schema_migrations(name) VALUES ('{name}');"])
    statements.extend([
        COLUMNS,
        f"DO $$ BEGIN IF NOT ({MIGRATED}) OR EXISTS (SELECT 1 FROM brand_videos) "
        "OR EXISTS (SELECT 1 FROM brand_video_uploads) OR EXISTS (SELECT 1 FROM brand_video_chunks) "
        "OR EXISTS (SELECT 1 FROM direct_channel_jobs WHERE source_video IS NOT NULL OR scheduled_at IS NOT NULL "
        "OR next_check_at IS NOT NULL) THEN RAISE EXCEPTION 'invalid original migration'; END IF; END $$;",
        "COMMIT;",
    ])
    return "\n".join(statements)


def media_tools():
    for name in ("ffmpeg", "ffprobe", "prlimit"):
        tool = Path("/usr/bin") / name
        need(tool.is_file() and tool.resolve() == tool and tool.stat().st_uid == 0 and
             not tool.stat().st_mode & 0o022 and os.access(tool, os.X_OK), "missing or unsafe " + name)
    r.app("/usr/bin/prlimit", "--cpu=5", "--", "/usr/bin/ffprobe", "-version")
    encoders = r.app("/usr/bin/ffmpeg", "-hide_banner", "-encoders")
    need(b" libx264 " in encoders and b" aac " in encoders, "media codecs missing")
    out("MEDIA_TOOLS_OK")


app = r.app


def isolated(*args, **kw):
    # Keep the existing stage and schema rehearsal helpers. Unit tests and
    # the Next build have neither network nor a live PostgreSQL socket.
    if args[:4] != ("node", "--import", "tsx", "--test") and args != ("npm", "run", "build"):
        return app(*args, **kw)
    cwd = kw.pop("cwd")
    seconds = int(kw["timeout"]) - 10
    return r.run("systemd-run", "--no-ask-password", "--quiet", "--wait", "--pipe", "--collect",
                 "--uid=unda", "--gid=unda", "--working-directory=" + str(cwd),
                 "-p", f"RuntimeMaxSec={seconds}s", "-p", "PrivateNetwork=yes", "-p", "PrivateTmp=yes",
                 "-p", "NoNewPrivileges=yes", "-p", "InaccessiblePaths=/run/postgresql",
                 "/usr/bin/env", "-i", "HOME=/tmp", "PATH=" + os.environ["PATH"], "USER=unda", "LOGNAME=unda",
                 "LANG=C.UTF-8", "NEXT_TELEMETRY_DISABLED=1", *args, data=b"", **kw)


def test_copy(head, folder, full):
    # ms.integration uses an empty private cluster and only production DDL.
    # It also tests all migration files from Git in synthetic private schemas.
    original = ms.SQL_FILE, ms.migrated, ms.migration_sql, ms.prepare_public, r.app
    try:
        ms.SQL_FILE = "db/migrations/" + MIGRATIONS[0]
        ms.migrated, ms.migration_sql, r.app = migrated, migration_sql, isolated
        ms.prepare_public = lambda save, target, dry=False: need(dry, "app only")
        ms.test_copy(head, folder, full)
    finally:
        ms.SQL_FILE, ms.migrated, ms.migration_sql, ms.prepare_public, r.app = original


def backup(save):
    before = set(save.glob("database.*/unda.dump"))
    applied = migrated()
    vr.backup(save)
    created = set(save.glob("database.*/unda.dump")) - before
    need(len(created) == 1, "missing database checkpoint")
    catalog = r.run("pg_restore", "-l", created.pop())
    tables = ["direct_channel_jobs", "direct_channel_files", "weekly_video_production", "reel_credit_reservations"]
    if applied:
        tables.extend(["brand_videos", "brand_video_uploads", "brand_video_chunks"])
    for table in tables:
        need(("TABLE DATA public " + table + " ").encode() in catalog, "incomplete backup " + table)


def check_app(save, head, target, active):
    vr.check_stage(save, head, target, active)
    need((target / ".next/server/instrumentation.js").is_file(), "missing scheduler bundle")
    need((target / vr.WORKER).read_bytes() == r.blob(head, vr.WORKER), "worker drift")
    if active:
        need(migrated(), "inactive upload schema")


def baseline_sources():
    p.v.check_sources(OLD, sorted(ms.FILES))
    need(all(not os.path.lexists(OLD / name) for name in SQL_FILES), "migration in baseline")
    for name in vr.SQL_FILES | {vr.WORKER, weekly.SQL_FILE}:
        need((OLD / name).read_bytes() == r.blob(BASE, name), "baseline drift " + name)


def idle():
    # rf.switch repeats this check after the worker heartbeat is gone, during
    # recovery and before restarting it. Never strand a scheduled publication.
    vr.video_idle()
    need(r.sql("""SELECT count(*) FROM direct_channel_jobs WHERE
        state IN ('preparing','waiting','publishing','processing') OR (state='draft' AND scheduled_at IS NOT NULL);
        SELECT count(*) FROM brand_video_uploads WHERE state IN ('uploading','queued','running');
        SELECT count(*) FROM brand_videos WHERE analysis_state IN ('queued','running');""") == "0\n0\n0",
         "video upload, review or delivery pending")


def switch(save, head, target, forward, previous):
    rf.idle = idle
    mask = signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGHUP, signal.SIGINT, signal.SIGTERM])
    try:
        ms.im.switch(save, head, target, forward)
        try:
            check_app(save, head, target, forward)
            need(ms.settings() == previous, "runtime setting drift")
            ms.operator_check(target if forward else OLD)
        except BaseException:
            ms.im.switch(save, head, target, not forward)
            out("RESTORED")
            raise
    finally:
        signal.pthread_sigmask(signal.SIG_SETMASK, mask)


def main(mode):
    need(mode in ("check", "t", "p", "s", "v", "d", "rollback"), "action")
    head = r.git("rev-parse", "--verify", "HEAD").decode().strip()
    manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ("unda-uv-" + target.name)
    tests = r.BACKUPS / ("unda-uv-tests-" + target.name)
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
    baseline = r.BACKUPS / ("unda-vr27-" + OLD.name)
    weekly.protected(baseline)
    need((baseline / "commit").read_text() == BASE, "baseline checkpoint")
    ms.out = y.out = rf.out = out
    previous = ms.settings()
    p.timers(active)
    need(ms.im.migrated() and ms.migrated(), "missing baseline schema")
    need(r.sql("SELECT name FROM schema_migrations WHERE name LIKE '0054%';") == weekly.MIGRATION
         and r.sql(weekly.shape(weekly.NEW_EXPR) + ";") == "2", "weekly key schema drift")
    need(r.sql("SELECT name FROM schema_migrations WHERE left(name,4) IN ('0055','0056') ORDER BY name;").splitlines()
         == list(vr.MIGRATIONS) and r.sql("SELECT " + vr.MIGRATED + ";") == "t", "video schema drift")
    out("UPLOAD_SCHEMA", "applied" if migrated() else "pending")
    rf.worker(active)
    r.validate(OLD)
    ms.operator_check(active)
    baseline_sources()
    if active == target:
        check_app(save, head, target, True)
        if mode == "rollback":
            switch(save, head, target, False, previous)
            out("ROLLED_BACK", OLD.name, "APP_WORKERS_OK", "SCHEMA_RETAINED")
            return
        media_tools()
        ms.x.probes(True)
        out("VERIFIED", target.name, "APP_BETA_WORKERS_OK")
        return
    need(mode not in ("rollback", "v"), "inactive patch")
    r.services(OLD)
    media_tools()
    out("PREFLIGHT_OK")
    if mode == "check":
        return
    tests.mkdir(mode=0o700, exist_ok=True)
    weekly.protected(tests)
    test_copy(head, tests, mode == "t")
    if mode == "t":
        return
    if not os.path.lexists(save):
        need(not os.path.lexists(target), "missing checkpoint")
        r.TESTS = sorted(UNIT_TESTS)
        try:
            r.app = isolated
            r.stage(OLD, target, save, head, sorted(y.FILES), app_only=True)
        finally:
            r.app = app
        m.snapshot_workers(save, target)
    check_app(save, head, target, False)
    out("PREPARED", target.name)
    if mode == "s":
        p.g.ready()
        vr.video_idle()
        need(r.sql("""SELECT count(*) FROM direct_channel_jobs WHERE
             state IN ('preparing','waiting','publishing','processing');""") == "0", "delivery pending")
        backup(save)
        baseline_sources()
        ms.operator_check(OLD)
        need(ms.settings() == previous, "configuration changed during build")
        for name in SQL_FILES:
            need((target / name).read_bytes() == r.blob(head, name), "migration drift")
        if not migrated():
            r.sql(migration_sql(head), timeout=300)
        need(migrated(), "migration not applied")
        out("SCHEMA_OK", *MIGRATIONS)
        switch(save, head, target, True, previous)
        out("LIVE_OK", target.name, "APP_BETA_WORKERS_OK")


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
