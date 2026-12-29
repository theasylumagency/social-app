"""One beta pricing policy, no address arguments and no payment operations.

bash e35 check       Read-only eligibility, current status, and blockers
bash e35 on          Charge 1/100 for the verified study owner's plans and slots
bash e35 standard    Retain bank checkout at catalog prices
bash e35 off         Disable future checkouts under this policy

Only the first binding needs a free, completed study. The singleton is never
retargeted. A subsequent toggle keeps every receipt and entitlement intact.
"""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import resource
import socket
import sys
import types

HERE = Path(__file__).resolve().parent
BASE = "81ca23bbbf6c03f0bc685dc32da466522924b76b"
U35 = "4c636b965fdc4c886ca85e3302c62597f062c5a5"
MEMBER_TOOL = "801675fcd54015149b60872e2560a54fcb9d0538460d95ada686734692c45b4e"
MODES = {"on": (100, True), "standard": (1, True), "off": (1, False)}
MIGRATION = "db/migrations/0061_bog_plans.sql"


class Stop(Exception):
    pass


def require(ok, reason):
    if not ok:
        raise Stop(reason)


def member_tool():
    # Reuse the exact closed-beta invite parser, protected file and service
    # checks. Its own wrapper checks the release helper before loading it.
    path = HERE / "m34.py"
    data = path.read_bytes()
    require(path.resolve() == path and hashlib.sha256(data).hexdigest() == MEMBER_TOOL, "MEMBER_HELPER")
    mod = types.ModuleType("members")
    mod.__file__ = str(path)
    exec(compile(data, str(path), "exec"), mod.__dict__)
    return mod


def runtime(m, r):
    root = r.working(r.WEB)
    r.validate(root)
    head = r.git("rev-parse", "--verify", "HEAD").decode().strip()
    require(re.fullmatch("[0-9a-f]{40}", head) and root == r.ROOT / head[:12], "WRONG_RELEASE")
    # Only the exact original u35 build or its sealed u36 successor may
    # administer this assignment. The enrollment proof remains pinned to u34.
    release, parent = ("u35", BASE) if head == U35 else ("u36", U35)
    save = r.BACKUPS / ("unda-" + release + "-" + root.name)
    m.protected(save)
    require(m.trusted(save / "commit") == head.encode(), "CHECKPOINT")
    proof = json.loads(m.trusted(save / (release + "-ready.json")))
    require(proof["head"] == head and proof["app"] == parent, "WRONG_BUILD")
    for rel in (MIGRATION, ".next/BUILD_ID", ".next/server/app/cabinet/page.js",
                ".next/server/app/sandbox/pay/route.js", ".next/server/app/payment/bog/[id]/route.js",
                ".next/server/app/api/billing/bog/callback/route.js"):
        path = root / rel
        m.protected(path, False)
        require(path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest() == proof[rel], "BUILD_DRIFT")
    for rel in ("e35", "e35.py", release + "-files", MIGRATION):
        path = HERE / rel
        require(path.resolve() == path and path.read_bytes() == r.blob(head, rel), "CHECKOUT_DRIFT")
    require(r.credentials(True), "GATEWAY_DISABLED")
    require(r.sql("""BEGIN READ ONLY;
        SELECT has_table_privilege('public.bog_plan_access', 'SELECT')
           AND has_table_privilege('public.bog_plan_access', 'INSERT')
           AND has_table_privilege('public.bog_plan_access', 'UPDATE');
        COMMIT;""") == "t", "DATABASE_ROLE")
    return m.settings(r, root)


def owner_proof(m, r, config, env):
    # The invitation may have expired after successful redemption. A closed
    # grant is accepted only from its original protected enrollment checkpoint.
    members = [i for i in env[m.MEMBERS].split(",") if i.startswith("beta_email_")]
    require(len(members) == 1 and members[0] != env["META_TRIAL_OWNER_ID"], "AMBIGUOUS_MEMBER")
    prior = r.BACKUPS / ("unda-u34-" + BASE[:12])
    m.protected(prior)
    require(m.trusted(prior / "commit") == BASE.encode(), "BASE_CHECKPOINT")
    matches = set()
    for record in prior.glob("email-*/record"):
        m.protected(record.parent)
        entry = json.loads(m.trusted(record))
        values = m.parse(entry["after"].encode("ascii"))
        digest, member, _, _ = m.grant(values)
        if member != members[0]:
            continue
        if m.INVITE not in env:
            del values[m.INVITE]
        if m.serialize(values) == config:
            matches.add((member, digest))
    require(len(matches) == 1, "NO_EXACT_ENROLLMENT")
    member, digest = matches.pop()
    require(not m.privileged(digest, env), "PRIVILEGED_ACCOUNT")
    # Match both invite identity and address without putting either in SQL.
    return m.sha(member + ":" + digest)


def query(proof, mode):
    require(re.fullmatch("[0-9a-f]{64}", proof), "INVALID_PROOF")
    check = mode == "check"
    transaction = "READ ONLY" if check else "ISOLATION LEVEL SERIALIZABLE"
    locking = "" if check else "FOR UPDATE OF w, u"
    # No email, user ID, workspace ID or selector comes from command arguments.
    ctes = f"""BEGIN {transaction};
SET LOCAL search_path=pg_catalog,public;
SET LOCAL statement_timeout='10s';
SET LOCAL lock_timeout='4s';
WITH target AS (
 SELECT u.id AS owner_id, w.id AS workspace_id
 FROM auth_user u JOIN workspaces w ON w.owner_user_id=u.id
 WHERE u."emailVerified" AND encode(sha256(convert_to(u.id||':'||
   encode(sha256(convert_to(lower(btrim(u.email)),'UTF8')),'hex'),'UTF8')),'hex')='{proof}'
 AND EXISTS (SELECT FROM auth_account WHERE "userId"=u.id AND "providerId"='credential' AND password<>'')
 AND NOT EXISTS (SELECT FROM auth_account WHERE "userId"=u.id AND "providerId"<>'credential')
 {locking}
), candidates AS (
 SELECT t.*, a.enabled, a.divisor, a.singleton IS TRUE AS bound,
   EXISTS (SELECT FROM free_studies s JOIN brands b ON b.id=s.brand_id AND b.workspace_id=s.workspace_id
     JOIN brand_profiles p ON p.brand_id=b.id
     WHERE s.status='ready' AND s.owner_id=t.owner_id AND s.workspace_id=t.workspace_id AND NOT p.archived
       AND btrim(s.input->>'website') ~* '^(https?://)?(www[.])?rodo[.]ge/?$'
       AND btrim(p.website) ~* '^(https?://)?(www[.])?rodo[.]ge/?$') AS study,
   EXISTS (SELECT FROM workspace_subscriptions WHERE workspace_id=t.workspace_id)
     OR EXISTS (SELECT FROM sandbox_checkouts WHERE workspace_id=t.workspace_id
       AND (cycle_start IS NOT NULL OR state IN ('approved','reversed')))
     OR EXISTS (SELECT FROM personal_offers WHERE workspace_id=t.workspace_id AND starts_at IS NOT NULL) AS paid,
   EXISTS (SELECT FROM sandbox_checkouts WHERE workspace_id=t.workspace_id AND state IN ('created','processing'))
     OR EXISTS (SELECT FROM personal_offers WHERE workspace_id=t.workspace_id
       AND status IN ('processing','review','refund_pending')) AS pending
 FROM target t LEFT JOIN bog_plan_access a USING(owner_id, workspace_id)
), eligible AS (
 SELECT * FROM candidates WHERE (SELECT count(*) FROM candidates)=1 AND NOT pending
 AND (bound OR (study AND NOT paid AND NOT EXISTS(SELECT FROM bog_plan_access)))
)"""
    if check:
        return ctes + """
SELECT count(*), count(*) FILTER (WHERE study), count(*) FILTER (WHERE paid), count(*) FILTER (WHERE pending),
       (SELECT count(*) FROM bog_plan_access), count(*) FILTER (WHERE bound),
       count(*) FILTER (WHERE enabled), count(*) FILTER (WHERE enabled AND divisor=100),
       (SELECT count(*) FROM eligible)
FROM candidates;
COMMIT;"""
    divisor, enabled = MODES[mode]
    return ctes + f""",
changed AS (
 INSERT INTO bog_plan_access AS a(singleton,owner_id,workspace_id,divisor,enabled)
 SELECT true, owner_id, workspace_id, {divisor}, {str(enabled).lower()}
 FROM eligible WHERE {"true" if mode == "on" else "bound"}
 ON CONFLICT (singleton) DO UPDATE SET
    divisor=excluded.divisor, enabled=excluded.enabled, updated_at=now()
 WHERE a.owner_id=excluded.owner_id AND a.workspace_id=excluded.workspace_id
 RETURNING 1
)
SELECT count(*) FROM changed;
COMMIT;"""


def inspect(r, proof):
    result = r.sql(query(proof, "check"))
    require(re.fullmatch(r"[0-9]+(?:[|][0-9]+){8}", result), "INVALID_COUNTS")
    keys = "owner study paid pending total bound enabled discount ready".split()
    row = dict(zip(keys, map(int, result.split("|"))))
    print("E35", *[k + "=" + str(v) for k, v in row.items()], flush=True)
    return row


def execute(mode):
    m = member_tool()
    r = m.wrapper()
    config, env = runtime(m, r)
    proof = owner_proof(m, r, config, env)
    before = inspect(r, proof)
    if mode == "check":
        return
    require(before["total"] == before["bound"], "DIFFERENT_BINDING")
    require(before["bound"] or mode == "on", "NO_BINDING")
    require(not before["pending"], "PAYMENT_IN_PROGRESS")
    require(before["ready"] == 1, "INELIGIBLE")
    divisor, enabled = MODES[mode]
    desired = (1, int(enabled), int(enabled and divisor == 100))
    def state(row):
        return row["bound"], row["enabled"], row["discount"]
    if state(before) != desired:
        require(r.sql(query(proof, mode)) == "1", "PRECONDITIONS_CHANGED")
        require(state(inspect(r, proof)) == desired, "CHECK_STATE")
    print("E35", mode.upper(), "OK", flush=True)


def main():
    require(os.geteuid() == 0 and os.environ.get("SUDO_USER") == "ubuntu"
            and socket.gethostname().split(".")[0] == "unda-prod-01", "SERVER_ONLY")
    os.umask(0o077)
    os.environ["PATH"] = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    mode = sys.argv[1] if len(sys.argv) == 2 else "check"
    require(len(sys.argv) <= 2 and (mode == "check" or mode in MODES), "UNKNOWN_ACTION")
    with open("/run/lock/unda-public.lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        execute(mode)


if __name__ == "__main__":
    try:
        main()
    except Stop as err:
        print("E35 STOP", err)
        sys.exit(1)
    except Exception:
        print("E35 STOP HOST_CHECK_FAILED")
        sys.exit(1)
