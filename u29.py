"""Cabinet-only release from the verified u28 checkpoint.

bash u29 manifest [local-parent]       compare the reviewed Git snapshots
bash u29 check | t | p | s | v | d    preflight, test, prepare, ship, verify, diagnose
bash u29 rollback                      restore u28 app and workers
bash u29 a                             anonymous research counts for verification
bash u29 i                             read-only, one test profile only
bash u29 r                             checkpoint and rewind that study
bash u29 restore                       exact inverse, only while still untouched

Release and data operations are independent. No schema, public site, access,
payment, publishing, infrastructure or credential changes.
"""
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import resource
import socket
import sys

HERE = Path(__file__).resolve()
spec = importlib.util.spec_from_file_location("teams_release", HERE.with_name("u28.py"))
u28 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(u28)
uv = u28.uv
vr, weekly, ms, r, p, m, y, rf, need = uv.vr, uv.weekly, uv.ms, uv.r, uv.p, uv.m, uv.y, uv.rf, uv.need
BASE = ms.BASE = rf.BASE = p.s.BASE = "b072178eacf358083c8d281d0c2222bb617628ac"
OLD = u28.OLD = uv.OLD = ms.OLD = rf.OLD = y.OLD = ms.h.OLD = ms.b.n.PREVIOUS = m.PREVIOUS = r.ROOT / BASE[:12]
TOOLS = {"u29", "u29.py", "u29-files"}
UNIT_TESTS = set(uv.UNIT_TESTS) | {
    "tests/brand-discovery.test.mts", "tests/social-strategy.test.mts",
    "tests/cabinet-research-studio-ui.test.mts", "tests/cabinet-studio-held.test.mts",
}
DB_TESTS = set(uv.DB_TESTS) | {"tests/brand-discovery.integration.test.mts"}


def out(*args):
    p.out("U29", *args)


def manifest(head, parent=BASE):
    r.git("merge-base", "--is-ancestor", parent, head)
    names = r.blob(head, "u29-files").decode().splitlines()
    files = set(names)
    need(names == sorted(files) and all(
        p.s.ALLOWED.fullmatch(name) and name.startswith(("src/", "tests/"))
        and Path(name).as_posix() == name and ".." not in Path(name).parts and ".env" not in name
        and name not in r.HOST_OWNED for name in files), "invalid or unsorted u29-files")
    need(any(name.startswith("src/") for name in files), "missing app changes")
    delta = set(r.git("diff", "--no-renames", "--name-only", "-z", parent, head).decode().split("\0")) - {""}
    need(delta == files | TOOLS, "unexpected diff " + str(sorted(delta ^ (files | TOOLS))))
    # Include prior weekly and user-upload suites. Nothing from unrelated
    # branches, production databases or model credentials is used for tests.
    previous = set()
    for source in ("vr27-files", "uv-files", "u28-files"):
        previous.update(r.blob(head, source).decode().splitlines())
    for name in files | previous:
        if name.startswith("tests/") and name.endswith((".test.mts", ".test.mjs")):
            if ".integration." in name or name == "tests/strategy-council.test.mts":
                DB_TESTS.add(name)
            elif name not in DB_TESTS:
                UNIT_TESTS.add(name)
    need(not UNIT_TESTS & DB_TESTS, "test suites overlap")
    ms.FILES = files | vr.FIXTURES | {"scripts/public/google-privacy.mjs", "tests/short-study-fixture.ts"}
    ms.TESTS, ms.DB_TESTS = UNIT_TESTS, DB_TESTS
    y.FILES = ms.FILES | UNIT_TESTS | DB_TESTS
    y.TOOLS = ms.PRIOR | ms.TOOLS | weekly.TOOLS | vr.TOOLS | uv.TOOLS | u28.TOOLS | TOOLS | {
        "brands.py", "ut27", "ut27.py", "ut27-files",
    }
    helpers = y.TOOLS | p.HELPERS | p.DEPLOY
    if parent != BASE:
        # Local source bundles need not contain obsolete shell launchers.
        helpers = {name for name in helpers if name.endswith(".py")} | TOOLS
    for name in sorted(y.FILES | helpers):
        path = HERE.parent / name
        need(path.resolve() == path and path.is_file() and path.read_bytes() == r.blob(head, name),
             "source drift " + name)
    for name in sorted(y.FILES):
        need(name not in r.HOST_OWNED and
             r.git("--literal-pathspecs", "ls-tree", head, "--", name).startswith(b"100644 blob "),
             "source mode " + name)
    out("MANIFEST_OK", head[:12], len(files), "CHANGED", len(y.FILES), "STAGED",
        len(UNIT_TESTS), "UNIT", len(DB_TESTS), "DB")


def test_copy(head, folder, full):
    original = ms.SQL_FILE, ms.migrated, ms.prepare_public, r.app
    try:
        ms.SQL_FILE = "db/migrations/0060_brand_materials.sql"
        ms.migrated, r.app = u28.migrated, uv.isolated
        ms.prepare_public = lambda save, target, dry=False: need(dry, "app only")
        ms.test_copy(head, folder, full)
    finally:
        ms.SQL_FILE, ms.migrated, ms.prepare_public, r.app = original


def baseline_sources():
    p.v.check_sources(OLD, sorted(ms.FILES))
    for name in u28.SQL_FILES | uv.SQL_FILES | vr.SQL_FILES | {vr.WORKER, weekly.SQL_FILE, "scripts/public/policies.mjs"}:
        need((OLD / name).read_bytes() == r.blob(BASE, name), "baseline drift " + name)


# Single reviewed fixture. Digest of the exact brand key, name and canonical
# URL (without a trailing slash). No arbitrary selector or customer ID input.
FIXTURE = "b3fb48ebfa41b32a3b21280a1b36111e75c3d1ba488fdb87e68a5997014ed467"
SCOPE = f"""FROM brands b JOIN brand_profiles bp ON bp.brand_id=b.id
    JOIN workspaces w ON w.id=b.workspace_id
    WHERE encode(sha256(convert_to(concat_ws('|',b.id,bp.name,rtrim(bp.website,'/')),'UTF8')),'hex')='{FIXTURE}'
      AND NOT bp.archived AND bp.site_state='existing' AND bp.notes=''"""
BLOCK = """brand_channel_operating_policies brand_channel_operating_policy_events
    brand_material_revisions brand_operating_rules brand_video_uploads brand_videos
    brand_work_notes cabinet_discussions cabinet_site_requests cabinet_strategy_events
    cabinet_week_versions contextual_notes direct_channel_jobs editorial_revisions
    facebook_spaces free_studies ga_connections ga_intents ig_trial_attempts
    ig_trial_connections meta_trial_attempts reel_jobs reel_profiles social_connection_intents
    social_content_schedules social_provider_account_bindings social_provider_profiles
    social_publication_inputs social_publishing_accounts social_week_reviews
    visual_generations weekly_briefs weekly_planning_runs weekly_video_production""".split()
# Parent-first restore order. Include cross-brand links when reading so that
# corrupt foreign keys can never trigger a hidden cascade into another brand.
GRAPH = {
    "sources": "brand_id=b.id",
    "source_snapshots": "brand_id=b.id OR source_id IN (SELECT id FROM sources WHERE brand_id=b.id)",
    "evidence": "brand_id=b.id OR snapshot_id IN (SELECT id FROM source_snapshots WHERE brand_id=b.id)",
    "evidence_routings": "evidence_id IN (SELECT id FROM evidence WHERE brand_id=b.id)",
    "ingestion_runs": """brand_id=b.id OR source_id IN (SELECT id FROM sources WHERE brand_id=b.id)
        OR snapshot_id IN (SELECT id FROM source_snapshots WHERE brand_id=b.id)""",
    "knowledge_mutation_proposals": "ingestion_run_id IN (SELECT id FROM ingestion_runs WHERE brand_id=b.id)",
    "knowledge_claims": "brand_id=b.id",
    "brand_dossiers": "brand_id=b.id OR session_id IN (SELECT id FROM brand_discovery_sessions WHERE brand_id=b.id)",
}
ROOTS = ("brand_discovery_sessions", "social_strategies")
EMPTY = """{"sources":[],"sourceWarnings":[],"understanding":null,"evidence":[],"hypotheses":[],
    "feedback":{"stances":[],"founderAudiences":[],"selectedGoalIds":null},
    "landscape":null,"profiles":[],"envelope":null,"goals":[]}"""


def state_sql():
    checks = [f"CASE WHEN EXISTS(SELECT FROM {t} WHERE brand_id=b.id) THEN '{t}' END" for t in BLOCK]
    checks += ["""CASE WHEN EXISTS(SELECT FROM source_artifacts WHERE brand_id=b.id
        OR source_id IN (SELECT id FROM sources WHERE brand_id=b.id)
        OR snapshot_id IN (SELECT id FROM source_snapshots WHERE brand_id=b.id)) THEN 'source_artifacts' END""",
        """CASE WHEN EXISTS(SELECT FROM brand_portrait_events WHERE brand_id=b.id AND kind IN ('voice','topic'))
            THEN 'portrait_answers' END"""]
    parts = ["'brand',to_jsonb(b)", "'profile',to_jsonb(bp)", "'owner',w.owner_user_id",
             "'usage',(SELECT count(*) FROM model_usage WHERE brand_id=b.id)",
             "'events',(SELECT count(*) FROM brand_discovery_events e JOIN brand_discovery_sessions d ON d.id=e.session_id WHERE d.brand_id=b.id)",
             "'studyRuns',(SELECT count(*) FROM brand_discovery_model_runs m JOIN brand_discovery_sessions d ON d.id=m.session_id WHERE d.brand_id=b.id)",
             "'strategyRuns',(SELECT count(*) FROM social_strategy_model_runs m JOIN social_strategies s ON s.id=m.strategy_id WHERE s.brand_id=b.id)",
             "'blocked',array_remove(ARRAY[" + ",".join(checks) + "],NULL)"]
    for table, clause in {**GRAPH, **{name: "brand_id=b.id" for name in ROOTS}}.items():
        parts.append(f"'{table}',coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)) "
                     f"FROM {table} t WHERE {clause}),'[]'::jsonb)")
    return "SELECT jsonb_build_object(" + ",".join(parts) + ") " + SCOPE


# Store a reproducible target as well as the original. PostgreSQL owns JSON
# conversion throughout, preserving numeric precision and sub-ms timestamps.
def checkpoint_sql():
    clear = ",".join(f"'{table}','[]'::jsonb" for table in GRAPH)
    return f"""BEGIN READ ONLY; SET LOCAL search_path=public; SET LOCAL TIME ZONE 'UTC';
    WITH snapshot(s) AS ({state_sql()})
    SELECT jsonb_build_object('before',s,'after',s || jsonb_build_object({clear},
      'brand_discovery_sessions',jsonb_build_array(s#>'{{brand_discovery_sessions,0}}' || jsonb_build_object(
         'status','draft','step','sources','revision',2,'updated_at',now(),
         'payload','{EMPTY}'::jsonb || jsonb_build_object('input',s#>'{{brand_discovery_sessions,0,payload,input}}'))),
      'social_strategies',jsonb_build_array(s#>'{{social_strategies,0}}' || jsonb_build_object(
         'status','superseded','updated_at',now(),'payload',jsonb_build_object('studioReverted',true)))))
       ::text FROM snapshot;
    COMMIT;"""


def validate_fixture(data):
    need(not data["blocked"], "work outside study " + " ".join(data["blocked"]))
    bid = data["brand"]["id"]
    for table in (*GRAPH, *ROOTS):
        need(all(t.get("brand_id", bid) == bid for t in data[table]), "cross-brand reference " + table)
    need(all(len(data[k]) == 1 for k in (*ROOTS, "ingestion_runs", "brand_dossiers")), "unexpected study history")
    study, strategy = [data[k][0] for k in ROOTS]
    dossier = data["brand_dossiers"][0]
    sid = study["id"]
    need(study["status"] == "confirmed" and study["step"] == "ready" and strategy["status"] == "proposed"
         and all(t["revision"] == 1 and t["lease_token"] is None and t["lease_until"] is None
                 and t["error"] is None and t["owner_user_id"] == data["owner"] for t in (study, strategy))
         and strategy["id"] != sid and not strategy["payload"].get("studioReverted")
         and strategy["payload"].get("approvedAt") is None
         and strategy["payload"]["basis"]["sessionId"] == sid, "study no longer eligible")
    need(dossier["session_id"] == sid and dossier["revision"] == 1 and dossier["confirmed_by"] == data["owner"]
         and study["payload"] == dossier["payload"] and study["payload"]["input"]["website"] == data["profile"]["website"]
         and not study["payload"]["feedback"].get("founderAudiences")
         and not study["payload"].get("ownerResponses"), "study basis changed")
    source_ids = {s["id"] for s in data["sources"]}
    snapshot_ids = {s["id"] for s in data["source_snapshots"]}
    need(all(t["source_id"] in source_ids for t in data["source_snapshots"] + data["ingestion_runs"])
         and all(t["snapshot_id"] in snapshot_ids for t in data["evidence"] + data["ingestion_runs"]),
         "unrelated parent")
    need(data["ingestion_runs"][0]["id"] == "run:" + sid and
         all(t["id"] == "source:" + sid or t["id"].startswith(f"source:discovery:{sid}:1:") for t in data["sources"])
         and all(t["id"] == "snapshot:" + sid or t["id"].startswith(f"snapshot:discovery:{sid}:1:") for t in data["source_snapshots"])
         and all(t["id"].startswith(f"claim:{sid}:") for t in data["knowledge_claims"]), "unrelated knowledge")


def change_sql(raw, restore):
    # COPY over stdin avoids embedding any row data or identifiers in SQL logs.
    start, end = ("after", "before") if restore else ("before", "after")
    edits = []
    for table, clause in (GRAPH.items() if restore else reversed(GRAPH.items())):
        if restore:
            edits.append(f"INSERT INTO {table} OVERRIDING SYSTEM VALUE SELECT * "
                         f"FROM jsonb_populate_recordset(NULL::{table}, wanted->'{table}');")
        else:
            edits.append(f"DELETE FROM {table} t USING brands b WHERE b.id=bid AND ({clause});")
    for table in ROOTS:
        extra = "step=x.step,revision=x.revision," if table == ROOTS[0] else ""
        edits.append(f"UPDATE {table} t SET {extra}status=x.status,payload=x.payload,updated_at=x.updated_at "
                     f"FROM jsonb_populate_recordset(NULL::{table}, wanted->'{table}') x "
                     "WHERE t.id=x.id AND t.brand_id=bid;")
    locks = " ".join(f"PERFORM FROM {t} WHERE brand_id=bid FOR UPDATE;" for t in
                     (*ROOTS, "sources", "source_snapshots", "evidence", "ingestion_runs", "knowledge_claims", "brand_dossiers"))
    return f"""BEGIN;
SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='30s';
SET LOCAL search_path=public; SET LOCAL TIME ZONE 'UTC';
CREATE TEMP TABLE study_checkpoint (encoded text) ON COMMIT DROP;
COPY pg_temp.study_checkpoint FROM STDIN;
{raw.hex()}
\\.
DO $rewind$
DECLARE bid text; original jsonb; wanted jsonb; record_data jsonb;
BEGIN
  SELECT convert_from(decode(encoded,'hex'),'UTF8')::jsonb INTO STRICT record_data FROM pg_temp.study_checkpoint;
  original:=record_data->'{start}'; wanted:=record_data->'{end}';
  SELECT b.id INTO STRICT bid {SCOPE} FOR UPDATE OF b,bp;
  PERFORM pg_advisory_xact_lock(hashtext('brand-confirm:'||bid));
  {locks}
  IF ({state_sql()}) IS DISTINCT FROM original THEN RAISE EXCEPTION 'stale'; END IF;
  {' '.join(edits)}
  IF ({state_sql()}) IS DISTINCT FROM wanted THEN RAISE EXCEPTION 'verification failed'; END IF;
END $rewind$;
COMMIT;"""


def checkpoint(folder, raw=None):
    if raw is not None:
        folder.mkdir(mode=0o700, exist_ok=True)
    weekly.protected(folder)
    path = folder / "study.snapshot"
    if raw is not None:
        with path.open("xb") as stream:
            os.fchmod(stream.fileno(), 0o400)
            stream.write(hashlib.sha256(raw).hexdigest().encode() + b"\n" + raw)
            stream.flush()
            os.fsync(stream.fileno())
        for directory in (folder, folder.parent):
            fd = os.open(directory, os.O_DIRECTORY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
    need(path.resolve() == path and path.is_file() and path.stat().st_uid == os.geteuid()
         and path.stat().st_mode & 0o777 == 0o400, "unsafe checkpoint")
    digest, saved = path.read_bytes().split(b"\n", 1)
    need(hashlib.sha256(saved).hexdigest().encode() == digest, "damaged checkpoint")
    need(raw is None or raw == saved, "checkpoint differs")
    return saved


def rewind(mode):
    folder = r.BACKUPS / "unda-u29-study"
    raw = r.sql(checkpoint_sql()).encode()
    need(raw, "test profile not found or changed")
    current = json.loads(raw)["before"]
    out("MATCH", "STUDY/STRATEGY", "/".join(t["status"] for k in ROOTS for t in current[k]),
        "DOSSIERS", len(current["brand_dossiers"]), "SOURCES", len(current["sources"]),
        "CLAIMS", len(current["knowledge_claims"]), "USAGE", current["usage"], "EVENTS", current["events"])
    exists = os.path.lexists(folder / "study.snapshot")
    if not exists:
        need(mode != "restore", "missing study checkpoint")
        validate_fixture(current)
    if mode == "i" and not exists:
        out("REWIND_READY")
        return
    saved = checkpoint(folder, raw if not exists else None)
    pair = json.loads(saved)
    validate_fixture(pair["before"])
    need(current in (pair["before"], pair["after"]), "test changed after checkpoint")
    if mode == "i":
        out("REWOUND" if current == pair["after"] else "REWIND_READY")
        return
    restore = mode == "restore"
    need(current == pair["after" if restore else "before"], "already applied")
    r.sql(change_sql(saved, restore))
    need(json.loads(r.sql(checkpoint_sql()))["before"] == pair["before" if restore else "after"],
         "post-commit state changed; inspect before retry")
    out("STUDY_RESTORED" if restore else "STUDY_REWOUND", "PROFILE_AUDIT_USAGE_PRESERVED")


def main(mode):
    need(mode in ("check", "t", "p", "s", "v", "d", "rollback", "i", "r", "restore", "a"), "action")
    head = r.git("rev-parse", "--verify", "HEAD").decode().strip()
    manifest(head)
    target = r.ROOT / head[:12]
    save = r.BACKUPS / ("unda-u29-" + target.name)
    tests = r.BACKUPS / ("unda-u29-tests-" + target.name)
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
    baseline = r.BACKUPS / ("unda-u28-" + OLD.name)
    weekly.protected(baseline)
    need((baseline / "commit").read_text() == BASE, "baseline checkpoint")
    ms.out = y.out = rf.out = uv.out = u28.out = out
    uv.check_app = u28.check_stage
    previous = ms.settings()
    p.timers(active)
    u28.baseline_database()
    need(u28.migrated(), "missing u28 migration")
    if mode == "a":
        query = """SELECT concat_ws(' ',d.status,d.step,'v'||d.revision,
            'sources='||jsonb_array_length(d.payload->'sources'),
            'prices='||coalesce(jsonb_array_length(d.payload->'prices'),0),
            'local='||coalesce(jsonb_array_length(d.payload#>'{marketReview,local}'),0),'international='||coalesce(jsonb_array_length(d.payload#>'{marketReview,international}'),0),
            'author='||coalesce(d.payload#>>'{presentation,origin}','pending'),
            'blocks='||coalesce(jsonb_array_length(d.payload#>'{presentation,blocks}'),0),
            'runs='||(SELECT count(*) FROM brand_discovery_model_runs mr WHERE mr.session_id=d.id AND mr.revision=d.revision))
            FROM brand_discovery_sessions d WHERE d.brand_id=(SELECT b.id """ + SCOPE + ")"
        out("RESEARCH", r.sql(query))
        return
    if mode in ("i", "r", "restore"):
        rewind(mode)
        return
    ms.verify_public(baseline, True)
    rf.worker(active)
    r.validate(OLD)
    ms.operator_check(active)
    baseline_sources()
    if active == target:
        u28.check_stage(save, head, target, True)
        if mode == "rollback":
            uv.switch(save, head, target, False, previous)
            out("ROLLED_BACK", OLD.name, "APP_WORKERS_OK", "SCHEMA_RETAINED")
            return
        uv.media_tools()
        ms.x.probes(True)
        out("VERIFIED", target.name, "APP_BETA_WORKERS_OK")
        return
    need(mode not in ("rollback", "v"), "inactive patch")
    r.services(OLD)
    uv.media_tools()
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
            r.app = uv.isolated
            r.stage(OLD, target, save, head, sorted(y.FILES), app_only=True)
        finally:
            r.app = uv.app
        m.snapshot_workers(save, target)
    u28.check_stage(save, head, target, False)
    out("PREPARED", target.name)
    if mode == "s":
        p.g.ready()
        uv.idle()
        u28.backup(save)
        baseline_sources()
        ms.operator_check(OLD)
        need(ms.settings() == previous and u28.migrated(), "runtime drift")
        ms.verify_public(baseline, True)
        uv.switch(save, head, target, True, previous)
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
