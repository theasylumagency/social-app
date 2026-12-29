"""One short-lived email invitation on the reviewed u34 build.

bash m34 status   Show grant, eligibility and remaining seconds, without a target.
bash m34 inspect  Check one normalized email SHA-256 without changing anything.
bash m34 invite   Reserve one new password account for 30 minutes.
bash m34 close    Remove the grant. Retain only a verified, redeemed member.
bash m34 undo     Restore the exact prior list, including after a redeemed close.

Actions other than status take only a full digest through a hidden terminal
prompt. No SQL writes, no plaintext addresses, no provider or role changes.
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
import warnings

WRAPPER = "a18dc57b60ddcb6b3979014124a83cab12e13eb270eb3666c87e36435c064e5c"
HERE = Path(__file__).resolve().parent
CFG = Path("/etc/unda/beta.env")
MEMBERS = "UNDA_BETA_MEMBER_IDS"
INVITE = "UNDA_BETA_EMAIL_INVITE"
GOOGLE = "UNDA_BETA_GOOGLE_INVITE"
EXPECTED = {"UNDA_ACCESS_MODE", MEMBERS, "UNDA_REVIEW_DIGEST", "UNDA_REVIEW_UNTIL"}
HEX = re.compile("[0-9a-f]{64}")
IDENTITY = re.compile(r"[A-Za-z0-9_.:-]{1,256}")
APP = {"src/lib/auth/beta-email.ts", "src/app/beta/login/route.ts",
       "src/app/(auth)/login/page.tsx", "src/app/(auth)/auth-form.tsx"}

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


def protected(path, private=True):
    st = path.lstat()
    require(path.resolve() == path and st.st_uid == 0 and not st.st_mode & (0o077 if private else 0o022),
            "UNSAFE_PATH")


def trusted(path):
    protected(path)
    st = path.stat()
    require(path.is_file() and st.st_nlink == 1 and st.st_gid == 0 and st.st_mode & 0o777 == 0o600,
            "UNSAFE_FILE")
    return path.read_bytes()


def release(r):
    root = r.working(r.WEB)
    r.validate(root)
    head = r.git("rev-parse", "--verify", "HEAD").decode().strip()
    require(re.fullmatch("[0-9a-f]{40}", head) and root == r.ROOT / head[:12], "WRONG_RELEASE")
    save = r.BACKUPS / ("unda-u34-" + root.name)
    protected(save)
    require(trusted(save / "commit") == head.encode(), "WRONG_CHECKPOINT")
    proof = json.loads(trusted(save / "u34-ready.json"))
    require(proof["head"] == head, "WRONG_CHECKPOINT")
    for name in ("BUILD_ID", "server/app/beta/login/route.js", "server/app/(auth)/login/page.js"):
        build = root / ".next" / name
        protected(build, False)
        require(proof[build.name] == hashlib.sha256(build.read_bytes()).hexdigest(), "WRONG_BUILD")
    for name in ("m34", "m34.py", "u34-files", *APP):
        path = HERE / name
        blob = r.blob(head, name)
        require(path.resolve() == path and path.read_bytes() == blob, "CHECKOUT_DRIFT")
        if name in APP:
            protected(root / name, False)
            require((root / name).read_bytes() == blob, "RELEASE_DRIFT")
    require(APP <= set((HERE / "u34-files").read_text().splitlines()), "INCOMPLETE_RELEASE")
    return root, save


def parse(raw):
    require(raw.endswith(b"\n") and b"\r" not in raw, "INVALID_CONFIG")
    lines = raw.decode("ascii").splitlines()
    values = dict(line.split("=", 1) for line in lines)
    require(len(lines) == len(values) and EXPECTED <= set(values) <= EXPECTED | {INVITE, GOOGLE},
            "UNKNOWN_SETTINGS")
    ids = values[MEMBERS].split(",")
    require(all(IDENTITY.fullmatch(i) for i in ids) and len(set(ids)) == len(ids), "INVALID_MEMBERS")
    require(values["UNDA_ACCESS_MODE"] == "closed-beta", "NOT_CLOSED_BETA")
    return values


def serialize(values):
    result = "".join(k + "=" + v + "\n" for k, v in values.items()).encode("ascii")
    require(parse(result) == values)
    return result


def settings(r, root):
    require(r.working(r.WEB) == root, "RELEASE_CHANGED")
    pid = int(r.show(r.WEB.name, "MainPID"))
    require(pid > 1 and Path(f"/proc/{pid}/cwd").resolve(strict=True) == root, "PROCESS_CHANGED")
    protected(CFG.parent, False)
    drop = r.WEB.with_name(r.WEB.name + ".d") / "95-beta.conf"
    require(trusted(drop) == b"[Service]\nEnvironmentFile=/etc/unda/beta.env\n")
    current = trusted(CFG)
    values = parse(current)
    env = r.environment()
    require(all(env.get(k) == values.get(k) for k in EXPECTED | {INVITE, GOOGLE}), "LIVE_SETTINGS_DIFFER")
    require(r.is_admin(env) and env.get("UNDA_VISUAL_PILOT_EMAILS", "").strip()
            and env.get("BILLING_MODE") == "flitt-sandbox"
            and env.get("SOCIAL_PUBLISHING_ENABLED", "false") == "false"
            and env.get("META_TRIAL_OWNER_ID") in env[MEMBERS].split(",")
            and env.get("BETTER_AUTH_URL", "").rstrip("/") == r.ORIGIN
            and len(env.get("BETTER_AUTH_SECRET", "")) >= 32, "UNEXPECTED_RUNTIME")
    return current, env


def mail_ready(env):
    mode = env.get("AUTH_EMAIL_MODE")
    if mode == "preview":
        return False
    if mode == "resend" or env.get("RESEND_API_KEY"):
        return bool(env.get("RESEND_API_KEY", "").strip())
    port = env.get("SMTP_PORT") or "587"
    return (all(env.get(k, "").strip() for k in ("SMTP_HOST", "SMTP_FROM"))
            and bool(env.get("SMTP_USER")) == bool(env.get("SMTP_PASSWORD"))
            and bool(re.fullmatch("[0-9]{1,5}", port)) and 1 <= int(port) <= 65535)


def member_id(digest, nonce):
    return "beta_email_" + sha("unda:beta:email:v1:" + nonce + ":" + digest)


def grant(env):
    match = re.fullmatch(r"v1:([1-9][0-9]{9}):([1-9][0-9]{9}):([a-f0-9]{64}):([a-f0-9]{64})", env[INVITE])
    require(match and int(match[2]) == int(match[1]) + 1800, "INVALID_GRANT")
    member = member_id(match[3], match[4])
    require(env[MEMBERS].split(",")[-1] == member, "RESERVATION_DRIFT")
    return match[3], member, int(match[1]), int(match[2])


def privileged(digest, env):
    return any(sha(email.strip().lower()) == digest
               for name in ("UNDA_ADMIN_EMAILS", "UNDA_VISUAL_PILOT_EMAILS")
               for email in env.get(name, "").split(",") if email.strip())


def account(sql, digest, member=""):
    # A matching email OR a reserved ID collision blocks a new invitation.
    require(HEX.fullmatch(digest) and (not member or re.fullmatch("beta_email_[0-9a-f]{64}", member)))
    result = sql(f"""BEGIN READ ONLY;
    SET LOCAL search_path=pg_catalog,public;
    SET LOCAL statement_timeout='8s';
    WITH users AS (
      SELECT id, "emailVerified", encode(sha256(convert_to(lower(btrim(email)),'UTF8')),'hex') AS digest
      FROM auth_user
    )
    SELECT count(*),count(*) FILTER (WHERE id='{member}' AND digest='{digest}' AND "emailVerified" IS TRUE
      AND EXISTS (SELECT 1 FROM auth_account WHERE "userId"=users.id AND "providerId"='credential'
                  AND password IS NOT NULL AND password <> '')
      AND NOT EXISTS (SELECT 1 FROM auth_account WHERE "userId"=users.id AND "providerId"<>'credential'))
    FROM users WHERE id='{member}' OR digest='{digest}';
    COMMIT;""")
    require(re.fullmatch(r"[0-9]+\|[0-9]+", result), "ACCOUNT_CHECK_FAILED")
    return "fresh" if result == "0|0" else "redeemed" if result == "1|1" else "conflict"


def eligible(r, env, digest, member):
    require(INVITE not in env and GOOGLE not in env, "INVITE_ALREADY_CONFIGURED")
    require(mail_ready(env), "MAIL_NOT_CONFIGURED")
    require(not privileged(digest, env) and member not in env[MEMBERS].split(",")
            and member != env["META_TRIAL_OWNER_ID"] and account(r.sql, digest, member) == "fresh",
            "INELIGIBLE_TARGET")


def form(r):
    result = r.run("curl", "-q", "--noproxy", "*", "--resolve", "app.unda.pro:443:127.0.0.1",
                   "--max-time", "10", "-sS", "-w", "\n%{http_code}\n%{redirect_url}", r.ORIGIN + "/login?register=1")
    body, code, redirect = result.rsplit(b"\n", 2)
    if code in (b"303", b"307") and redirect == (r.ORIGIN + "/login").encode():
        return False
    require(code == b"200", "LOGIN_UNAVAILABLE")
    return b"data-email-invite" in body


def report(r, env, digest, visible=None):
    seconds, redeemed, ready = 0, False, False
    if INVITE in env:
        target, member, start, end = grant(env)
        state = account(r.sql, target, member)
        now = int(time.time())
        seconds = end - now if start <= now < end else 0
        redeemed = state == "redeemed"
        ready = (seconds > 0 and state == "fresh" and member != env["META_TRIAL_OWNER_ID"]
                 and not privileged(target, env) and mail_ready(env) and GOOGLE not in env)
    flags = dict(mail=mail_ready(env), google_grant=GOOGLE in env, grant=INVITE in env,
                 redeemed=redeemed, eligible=ready, form=form(r) if visible is None else visible,
                 remaining_seconds=seconds)
    if digest:
        fresh = account(r.sql, digest) == "fresh"
        allowed = not privileged(digest, env)
        flags.update(new=fresh, nonprivileged=allowed, can_invite=fresh and allowed and mail_ready(env)
                     and GOOGLE not in env and INVITE not in env)
    print("M34", *(key + "=" + str(int(value)) for key, value in flags.items()))


def record(save, before, after):
    folder = Path(tempfile.mkdtemp(dir=save, prefix="email-"))
    protected(folder)
    with (folder / "record").open("x") as stream:
        json.dump(dict(before=before.decode(), after=after.decode()), stream)
        stream.flush()
        os.fsync(stream.fileno())


def restore(save, raw, digest, mode, env, sql):
    for file in save.glob("email-*/record"):
        rec = json.loads(trusted(file))
        before, after = rec["before"].encode(), rec["after"].encode()
        values = parse(after)
        target, member, _, _ = grant(values)
        if digest != target:
            continue
        del values[INVITE]
        retained = serialize(values)
        if raw != after and not (mode == "undo" and raw == retained):
            continue
        values[MEMBERS] = values[MEMBERS].rsplit(",", 1)[0]
        require(serialize(values) == before, "INVALID_CHECKPOINT")
        if mode == "undo":
            return before
        state = account(sql, target, member)
        require(state != "conflict", "UNEXPECTED_ACCOUNT")
        if state == "redeemed":
            require(not privileged(target, env) and member != env["META_TRIAL_OWNER_ID"], "UNEXPECTED_ROLE")
            return retained
        return before
    raise Stop("NO_EXACT_CHECKPOINT")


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
    current, env = settings(r, root)
    require(current == expected and r.probe("/register") == "302"
            and r.probe("/api/auth/sign-up/email") == "403", "UNEXPECTED_ACCESS")
    return env


def activate(r, root, save, raw, desired, digest, mode, env):
    old = signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGHUP, signal.SIGINT, signal.SIGTERM])
    try:
        r.services(root)
        require(r.sql(IDLE).splitlines() == ["0"] * 7, "ACTIVE_WORK_RETRY_LATER")
        require(settings(r, root) == (raw, env), "CONFIG_DRIFT")
        if mode == "invite":
            _, member, _, end = grant(parse(desired))
            eligible(r, env, digest, member)
            record(save, raw, desired)
        try:
            r.install(desired, CFG, CFG)
            live = restart(r, root, desired)
            visible = form(r)
            if mode == "invite":
                require(mail_ready(live) and not privileged(digest, live) and end > int(time.time())
                        and (visible or account(r.sql, digest, member) == "redeemed"), "FORM_UNAVAILABLE")
            else:
                require(not visible, "FORM_STILL_ACTIVE")
                # Recheck after restart so a concurrent redemption cannot silently lose membership.
                if mode == "close":
                    require(restore(save, raw, digest, mode, live, r.sql) == desired, "REDEMPTION_CHANGED")
        except BaseException:
            stored = trusted(CFG)
            require(stored in (raw, desired), "CONFIG_DRIFT")
            if stored == desired:
                r.install(raw, CFG, CFG)
                restart(r, root, raw)
            raise Stop("SWITCH_CANCELLED")
    finally:
        signal.pthread_sigmask(signal.SIG_SETMASK, old)
    print("M34", mode.upper(), "OK")
    report(r, live, None, visible)


def execute(r, digest, mode):
    root, save = release(r)
    raw, env = settings(r, root)
    if mode in ("status", "inspect"):
        report(r, env, digest)
        return
    if mode == "invite":
        nonce = secrets.token_hex(32)
        member = member_id(digest, nonce)
        eligible(r, env, digest, member)
        values = parse(raw)
        now = int(time.time())
        values[INVITE] = f"v1:{now}:{now+1800}:{digest}:{nonce}"
        values[MEMBERS] += "," + member
        desired = serialize(values)
    else:
        desired = restore(save, raw, digest, mode, env, r.sql)
    activate(r, root, save, raw, desired, digest, mode, env)


def main():
    require(os.geteuid() == 0 and os.environ.get("SUDO_USER") == "ubuntu"
            and socket.gethostname().split(".")[0] == "unda-prod-01", "SERVER_ONLY")
    os.umask(0o077)
    os.environ["PATH"] = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    mode = sys.argv[1] if len(sys.argv) == 2 else "status"
    require(len(sys.argv) <= 2 and mode in ("status", "inspect", "invite", "close", "undo"), "UNKNOWN_ACTION")
    digest = None
    if mode != "status":
        require(sys.stdin.isatty(), "INTERACTIVE_PROMPT_REQUIRED")
        warnings.simplefilter("error", getpass.GetPassWarning)
        digest = getpass.getpass("Email SHA-256: ")
        require(HEX.fullmatch(digest), "EXPECTED_DIGEST")
    with open("/run/lock/unda-public.lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        execute(wrapper(), digest, mode)


if __name__ == "__main__":
    try:
        main()
    except Stop as err:
        print("M34 STOP", err)
        sys.exit(1)
    except Exception:
        print("M34 STOP HOST_CHECK_FAILED")
        sys.exit(1)
