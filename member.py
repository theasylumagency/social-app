"""Operator-only, one-identity beta membership. The default is read-only.

bash member inspect    Check one digest and available registration capability.
bash member two        Check 2 unique 16–64 hex prefixes, same read-only checks.
bash member invite     Offer a new, non-privileged Google user 30 minutes.
bash member join       Add a verified, free-eligible existing user by stable ID.
bash member close      Close that invitation. Keep its ID only if redeemed.
bash member undo       Restore the exact previous member list for this change.

Supply a normalized email SHA-256, never the address, through the hidden prompt.
No SQL writes. No role, credential, publication, worker or proxy changes.
Requires the existing reviewed release-offers.py helper in this same directory.
"""
import fcntl
import getpass
import hashlib
import json
import os
from pathlib import Path
import re
import resource
import secrets
import signal
import socket
import sys
import tempfile
import time
import types

WRAPPER = "a18dc57b60ddcb6b3979014124a83cab12e13eb270eb3666c87e36435c064e5c"
SOURCES = {
    "src/lib/auth/beta-invite.ts": "def53794704b34a6f37686f53bd8fa1bba3d6c067f33c3a69a25650f79e54c39",
    "src/lib/auth/create-auth.ts": "9a63553f543102fb118778f0559de2ef3839a416bc73bc32e619f4689c1a85dd",
    "src/app/(auth)/login/page.tsx": "c75a306d7e09fde949372215c5d193fad29709b66a9c071a3269a70380c1fd14",
    "src/app/(auth)/auth-form.tsx": "909224b3b0b556b76ba5a0289f8dcea258b199cc4106b5c6a62cc29b0bde1ceb",
}
CFG = Path("/etc/unda/beta.env")
MEMBERS = "UNDA_BETA_MEMBER_IDS"
INVITE = "UNDA_BETA_GOOGLE_INVITE"
EXPECTED = {"UNDA_ACCESS_MODE", MEMBERS, "UNDA_REVIEW_DIGEST", "UNDA_REVIEW_UNTIL"}
HEX = re.compile("[0-9a-f]{64}")
IDENTITY = re.compile(r"[A-Za-z0-9_.:-]{1,256}")
QUERY = """BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path=pg_catalog,public;
SET LOCAL lock_timeout='1s';
SET LOCAL statement_timeout='8s';
WITH matches AS MATERIALIZED (
  SELECT id,"emailVerified" verified FROM auth_user
  WHERE encode(sha256(convert_to(lower(btrim(email)),'UTF8')),'hex')='{digest}'
), target AS (
  SELECT * FROM matches WHERE (SELECT count(*) FROM matches)=1
)
SELECT json_build_object('matches',(SELECT count(*) FROM matches),
 'account',(SELECT json_build_object(
 'id',t.id,'verified',t.verified,
 'google', EXISTS (SELECT 1 FROM auth_account WHERE "userId"=t.id AND "providerId"='google'),
 'password', EXISTS (SELECT 1 FROM auth_account WHERE "userId"=t.id AND "providerId"='credential' AND password IS NOT NULL),
 'eligible', t.verified AND NOT EXISTS (SELECT 1 FROM free_studies WHERE owner_id=t.id)
   AND NOT EXISTS (SELECT 1 FROM workspaces w WHERE w.owner_user_id=t.id AND (
    EXISTS (SELECT 1 FROM brands WHERE workspace_id=w.id) OR
    EXISTS (SELECT 1 FROM workspace_subscriptions WHERE workspace_id=w.id) OR
    EXISTS (SELECT 1 FROM billing_access WHERE workspace_id=w.id
      AND (cycle_start IS NOT NULL OR state IN ('approved','reversed')))))
 ) FROM target t));
COMMIT;"""
IDLE = """BEGIN READ ONLY;
SET LOCAL statement_timeout='8s';
SELECT count(*) FROM brand_discovery_sessions WHERE status='running' AND (lease_until IS NULL OR lease_until>now());
SELECT count(*) FROM free_studies WHERE status='running' AND lease_until>now();
SELECT count(*) FROM facebook_authorizations WHERE phase<>'done' AND expires_at>now();
SELECT count(*) FROM ig_trial_attempts WHERE created_at>now()-interval '10 minutes';
SELECT count(*) FROM social_connection_intents WHERE consumed_at IS NULL AND expires_at>now();
SELECT count(*) FROM facebook_posts WHERE status='sending' AND claimed_at>now()-interval '3 minutes';
SELECT count(*) FROM direct_channel_jobs WHERE state IN ('preparing','waiting','publishing','processing');
COMMIT;"""


class Stop(Exception):
    pass


def require(ok, code="CHECK_FAILED"):
    if not ok:
        raise Stop(code)


def sha(value):
    return hashlib.sha256(value.encode()).hexdigest()


def wrapper():
    path = Path(__file__).resolve().with_name("release-offers.py")
    require(path.resolve() == path and path.is_file())
    source = path.read_bytes()
    require(hashlib.sha256(source).hexdigest() == WRAPPER, "HELPER_VERSION")
    module = types.ModuleType("release")
    module.__file__ = str(path)
    exec(compile(source, str(path), "exec"), module.__dict__)
    return module


def capability(root):
    for name, digest in SOURCES.items():
        p = root / name
        if not p.is_file() or p.resolve() != p or hashlib.sha256(p.read_bytes()).hexdigest() != digest:
            return False
    server = root / ".next/server"
    if not all((server / f).is_file() for f in (
        "app/api/auth/[...all]/route.js", "app/(auth)/login/page.js")):
        return False
    # Verify both invitation lookup and server-bound OAuth context reached
    # the active build. Never load any application JavaScript as root.
    markers = {b"UNDA_BETA_GOOGLE_INVITE", b"undaGoogleRegistration"}
    for chunk in server.rglob("*.js"):
        if chunk.is_file() and chunk.resolve() == chunk and chunk.stat().st_size < 32 * 1024 * 1024:
            data = chunk.read_bytes()
            markers = {marker for marker in markers if marker not in data}
            if not markers:
                return True
    return False


def role_hashes(env, name):
    return {sha(m.strip().lower()) for m in env.get(name, "").split(",") if m.strip()}


def resolve(prefix, env, query):
    require(re.fullmatch("[a-f0-9]{16,64}",prefix), "EXPECTED_PREFIX")
    # Just the unique digest is retained locally. Distinct roles and a DB user
    # sharing a digest count as one identity. A collision aborts both reads.
    sql = f"""BEGIN READ ONLY;
    SET LOCAL statement_timeout='8s';
    SELECT DISTINCT d FROM (
        SELECT encode(sha256(convert_to(lower(btrim(email)),'UTF8')),'hex') AS d FROM public.auth_user
    ) hashes WHERE left(d,{len(prefix)})='{prefix}' LIMIT 2;
    COMMIT;"""
    hits = set(query(sql).splitlines())
    require(all(HEX.fullmatch(d) and d.startswith(prefix) for d in hits))
    for name in ("UNDA_ADMIN_EMAILS","UNDA_VISUAL_PILOT_EMAILS"):
        hits.update(x for x in role_hashes(env,name) if x.startswith(prefix))
    require(len(hits) <= 1, "AMBIGUOUS_PREFIX")
    return next(iter(hits), None)


def inspect(digest, env, query):
    require(HEX.fullmatch(digest), "EXPECTED_DIGEST")
    admin = digest in role_hashes(env, "UNDA_ADMIN_EMAILS")
    pilot = digest in role_hashes(env, "UNDA_VISUAL_PILOT_EMAILS")
    result = json.loads(query(QUERY.format(digest=digest)))
    acc = result["account"] or {}
    uid = acc.get("id")
    google = bool(env.get("GOOGLE_CLIENT_ID") and env.get("GOOGLE_CLIENT_SECRET"))
    meta_owner = uid is not None and uid == env.get("META_TRIAL_OWNER_ID")
    privileged = admin or pilot or meta_owner
    listed = uid in env[MEMBERS].split(",")
    return uid, dict(
        admin=admin, pilot=pilot, meta_owner=meta_owner,
        existing=result["matches"] > 0, ambiguous=result["matches"] > 1,
        verified=bool(acc.get("verified")), google=bool(acc.get("google")), password=bool(acc.get("password")),
        eligible=bool(acc.get("eligible")), member=listed, privileged=privileged,
        can_join=bool(uid and IDENTITY.fullmatch(uid) and not listed and not privileged and acc["verified"]
                      and acc["eligible"] and (acc["password"] or google and acc["google"]) and INVITE not in env),
        can_invite=bool(not privileged and result["matches"] == 0 and INVITE not in env and google),
    )


def parse(raw):
    require(raw.endswith(b"\n") and b"\r" not in raw)
    lines = raw.decode("ascii").splitlines()
    values = dict(line.split("=", 1) for line in lines)
    require(len(lines) == len(values) and set(values) in (EXPECTED, EXPECTED | {INVITE}))
    ids = values[MEMBERS].split(",")
    require(all(IDENTITY.fullmatch(i) for i in ids) and len(set(ids)) == len(ids))
    require(values["UNDA_ACCESS_MODE"] == "closed-beta")
    return values


def serialize(values):
    result = "".join(k + "=" + v + "\n" for k,v in values.items()).encode("ascii")
    require(parse(result) == values)
    return result


def plan(mode, digest, env, raw, lookup, now, capable):
    before = parse(raw)
    existing, state = inspect(digest, env, lookup)
    require(all(env.get(k) == v for k,v in before.items()) and (INVITE in env) == (INVITE in before))
    state["invite_supported"] = capable
    state["can_invite"] &= capable
    state["has_invite"] = INVITE in before
    if mode == "inspect":
        return state, None, None
    if mode == "invite":
        require(state["can_invite"], "NOT_ELIGIBLE_FOR_INVITATION")
        nonce = secrets.token_hex(32)
        reserved = "beta_google_" + sha("unda:beta:google:v1:" + nonce + ":" + digest)
        require(reserved != env["META_TRIAL_OWNER_ID"] and reserved not in before[MEMBERS].split(","))
        require(lookup("BEGIN READ ONLY; SELECT count(*) FROM auth_user WHERE id='" + reserved + "'; COMMIT;") == "0")
        before[INVITE] = f"v1:{now}:{now+1800}:{digest}:{nonce}"
    elif mode == "join":
        require(state["can_join"], "NOT_ELIGIBLE_TO_JOIN")
        reserved = existing
    else:
        raise Stop("INVALID_ACTION")
    before[MEMBERS] += "," + reserved
    return state, serialize(before), reserved


def trusted(path, mode):
    st = path.lstat()
    require(path.is_file() and path.resolve() == path and st.st_nlink == 1 and st.st_uid == st.st_gid == 0
            and st.st_mode & 0o777 == mode, "UNSAFE_FILE")
    return path.read_bytes()


def settings(r, root):
    require(r.working(r.WEB) == root)
    directory = CFG.parent
    require(directory.resolve() == directory and directory.stat().st_uid == 0 and not directory.stat().st_mode & 0o022)
    drop = r.WEB.with_name(r.WEB.name + ".d") / "95-beta.conf"
    require(trusted(drop, 0o600) == b"[Service]\nEnvironmentFile=/etc/unda/beta.env\n")
    current = trusted(CFG, 0o600)
    values = parse(current)
    env = r.environment()
    require(all(env.get(k) == v for k,v in values.items()) and (INVITE in env) == (INVITE in values),
            "LIVE_SETTINGS_DIFFER")
    require(env.get("BILLING_MODE") == "flitt-sandbox" and env.get("SOCIAL_PUBLISHING_ENABLED", "false") == "false"
            and env.get("META_TRIAL_OWNER_ID") in env[MEMBERS].split(",")
            and env.get("BETTER_AUTH_URL","").rstrip("/") == r.ORIGIN)
    return current, env


def restart(r, root, expected):
    r.run("systemctl", "restart", r.WEB.name)
    for _ in range(40):
        try:
            if r.probe("/login") == "200":
                break
        except RuntimeError:
            pass
        time.sleep(1)
    else:
        raise Stop("LOGIN_UNAVAILABLE")
    require(settings(r, root)[0] == expected and r.probe("/register") in ("302","303","307","308","403","404"),
            "UNEXPECTED_ACCESS")


def activate(r, root, raw, desired):
    old = signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGHUP,signal.SIGINT,signal.SIGTERM])
    try:
        require(settings(r, root)[0] == raw)
        require(r.sql(IDLE).splitlines() == ["0"] * 7, "ACTIVE_WORK_RETRY_LATER")
        try:
            r.install(desired, CFG, CFG)
            restart(r, root, desired)
        except BaseException:
            stored = trusted(CFG, 0o600)
            require(stored in (raw, desired), "CONFIG_DRIFT")
            if stored == desired:
                r.install(raw, CFG, CFG)
                restart(r, root, raw)
            raise Stop("SWITCH_CANCELLED")
    finally:
        signal.pthread_sigmask(signal.SIG_SETMASK, old)


def commit_receipt(r, before, after, digest, reserved, mode):
    folder = Path(tempfile.mkdtemp(dir=r.BACKUPS, prefix="unda-member-"))
    require(folder.resolve() == folder and folder.stat().st_uid == 0 and not folder.stat().st_mode & 0o077)
    record = dict(before=before.decode(), after=after.decode(), target=digest, member=reserved, action=mode)
    with (folder/"record").open("x") as f:
        json.dump(record,f)
        f.flush()
        os.fsync(f.fileno())


def receipt(r, digest, current):
    for file in r.BACKUPS.glob("unda-member-*/record"):
        value = json.loads(trusted(file, 0o600))
        if value["target"] == digest and value["after"].encode() == current:
            return value
    raise Stop("NO_EXACT_CHECKPOINT")


def describe(r, inputs):
    root = r.working(r.WEB)
    r.validate(root)
    pid = r.show(r.WEB.name, "MainPID")
    before, env = settings(r,root)
    supported = capability(root)
    rows = []
    for prefix in inputs:
        target = resolve(prefix,env,r.sql)
        if target is None:
            rows.append(None)
            continue
        _, flags = inspect(target,env,r.sql)
        require(not flags["ambiguous"], "AMBIGUOUS_ACCOUNT")
        rows.append(flags)
    require(pid == r.show(r.WEB.name,"MainPID") and settings(r,root)[0]==before,"LIVE_SETTINGS_DIFFER")
    print("GOOGLE",int(bool(env.get("GOOGLE_CLIENT_ID") and env.get("GOOGLE_CLIENT_SECRET"))),
          "INVITE_BUILD",int(supported),"INVITE_CONFIG",int(INVITE in env))
    for index, flags in enumerate(rows,1):
        if flags is None:
            print("SLOT",index,"NO_ACCOUNT_OR_ROLE")
            continue
        for cols in (("existing","verified","google","password"),("admin","pilot","meta_owner"),
                     ("member","eligible","can_join")):
            print("SLOT",index,*(k+"="+str(int(flags[k])) for k in cols))


def execute(r, digest, mode):
    root = r.working(r.WEB)
    r.validate(root)
    raw, env = settings(r, root)
    if mode in ("invite","join"):
        result, desired, member = plan(mode,digest,env,raw,r.sql,int(time.time()),capability(root))
        prior = raw
    else:
        rec = receipt(r, digest, raw)
        member, prior = rec["member"], rec["before"].encode()
        require(mode in ("close","undo"))
        desired = prior
        if mode == "close":
            require(rec["action"] == "invite", "NO_INVITATION")
            uid, data = inspect(digest,env,r.sql)
            require(not data["ambiguous"] and uid in (None,member), "UNEXPECTED_ACCOUNT")
            if uid is not None:
                require(data["verified"] and data["google"] and not data["privileged"], "UNEXPECTED_ACCOUNT")
                values = parse(raw)
                del values[INVITE]
                desired = serialize(values)
    require(parse(prior)[MEMBERS].split(",") + [member] == parse(raw if mode in ("undo","close") else desired)[MEMBERS].split(","))
    r.services(root)
    if mode in ("invite","join"):
        uid, state = inspect(digest, env, r.sql)
        require(state["can_invite"] if mode == "invite" else state["can_join"] and uid == member,
                "ELIGIBILITY_CHANGED")
    if mode != "undo" and desired != prior:
        commit_receipt(r, prior, desired, digest, member, mode)
    activate(r,root,raw,desired)
    print("MEMBER",mode.upper(),"OK")


def main():
    require(os.geteuid()==0 and os.environ.get("SUDO_USER")=="ubuntu"
            and socket.gethostname().split(".")[0]=="unda-prod-01", "SERVER_ONLY")
    os.umask(0o077)
    os.environ["PATH"]="/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    resource.setrlimit(resource.RLIMIT_CORE,(0,0))
    require(len(sys.argv) in (1,2))
    mode=sys.argv[1] if len(sys.argv)==2 else "inspect"
    require(mode in ("inspect","two","invite","join","close","undo"),"UNKNOWN_ACTION")
    require(sys.stdin.isatty(),"INTERACTIVE_PROMPT_REQUIRED")
    if mode in ("two","inspect"):
        count = 2 if mode=="two" else 1
        inputs = [getpass.getpass(f"Slot {i+1} SHA-256 prefix: ") for i in range(count)]
        require(all(re.fullmatch("[a-f0-9]{16,64}",p) for p in inputs),"EXPECTED_PREFIX")
        if count==2:
            require(not (inputs[0].startswith(inputs[1]) or inputs[1].startswith(inputs[0])),"SAME_OR_AMBIGUOUS_PREFIX")
        describe(wrapper(),inputs)
        return
    digest = getpass.getpass("Email SHA-256: ")
    require(HEX.fullmatch(digest), "EXPECTED_DIGEST")
    with open("/run/lock/unda-public.lock","a") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        execute(wrapper(),digest,mode)


if __name__=="__main__":
    try:
        main()
    except Stop as err:
        print("MEMBER STOP",err)
        sys.exit(1)
    except Exception:
        print("MEMBER STOP HOST_CHECK_FAILED")
        sys.exit(1)
