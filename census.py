"""Aggregate counts only. Requires reviewed u32 helpers and unda-prod-01."""
import hashlib
import json
import os
from pathlib import Path
import re
import resource
import socket
import sys
import types

WRAPPER = "a18dc57b60ddcb6b3979014124a83cab12e13eb270eb3666c87e36435c064e5c"
BASE = "1be974e500b6"
SQL = """BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog,public;
SET LOCAL lock_timeout='1s';
SET LOCAL statement_timeout='12s';
WITH people AS MATERIALIZED (
  SELECT u."emailVerified" AS verified,
    encode(sha256(convert_to(u.id,'UTF8')),'hex') = ANY(ARRAY[{members}]::text[]) AS listed,
    encode(sha256(convert_to(lower(btrim(u.email)),'UTF8')),'hex') = ANY(ARRAY[{admins}]::text[]) AS admin,
    encode(sha256(convert_to(u.id,'UTF8')),'hex') = '{pilot}' AS pilot,
    u."emailVerified"
    AND NOT EXISTS(SELECT 1 FROM free_studies f WHERE owner_id=u.id)
    AND NOT EXISTS(SELECT 1 FROM brands b WHERE b.workspace_id=w.id)
    AND NOT EXISTS(SELECT 1 FROM workspace_subscriptions s WHERE s.workspace_id=w.id)
    AND NOT EXISTS(SELECT 1 FROM billing_access c WHERE c.workspace_id=w.id AND
      (c.cycle_start IS NOT NULL OR c.state IN ('approved','reversed'))) AS eligible
  FROM auth_user u LEFT JOIN workspaces w ON w.owner_user_id=u.id
), live AS MATERIALIZED (
  SELECT merchant_id FROM billing_access WHERE state='approved' AND demo_refund_at IS NULL
    AND demo_expired_at IS NULL AND cycle_end>now()
), links AS MATERIALIZED (
  SELECT channel FROM social_provider_account_bindings WHERE provider='zernio'
    AND binding_status='active' AND connection_status='connected'
)
SELECT json_build_object(
 'users', (SELECT json_build_object('all',count(*),'verified',count(*) FILTER(WHERE verified),
     'beta',count(*) FILTER(WHERE listed AND verified),'admins',count(*) FILTER(WHERE admin),
     'pilot',count(*) FILTER(WHERE pilot)) FROM people),
 'free', (SELECT json_build_object('eligible',count(*) FILTER(WHERE eligible),
     'beta',count(*) FILTER(WHERE listed AND eligible),
     'studies',(SELECT count(*) FROM free_studies),'running',(SELECT count(*) FROM free_studies WHERE status='running')) FROM people),
 'data',json_build_object('workspaces',(SELECT count(*) FROM workspaces),'brands',(SELECT count(*) FROM brands),
     'discoveries',(SELECT count(*) FROM brand_discovery_sessions),'plans',(SELECT count(*) FROM weekly_planning_runs)),
 'live', (SELECT json_build_object('all',count(*),'bog',count(*) FILTER(WHERE merchant_id='bog'),
     'grant',count(*) FILTER(WHERE merchant_id='grant'),'pilot',count(*) FILTER(WHERE merchant_id='pilot'),
     'other',count(*) FILTER(WHERE merchant_id NOT IN ('pilot','grant','bog'))) FROM live),
 'bog', (SELECT json_build_object('orders',count(*),'paid',count(*) FILTER(WHERE state='approved'),
     'refund',count(*) FILTER(WHERE state='refunded'),'open',count(*) FILTER(WHERE state IN ('partial','review','pending'))) FROM offer_payments),
 'offers', (SELECT json_build_object('total',count(*),'pending',count(*) FILTER(WHERE status IN ('claimed','approved','processing','review','refund_pending')),
     'eventLog',(SELECT count(*) FROM offer_events)) FROM personal_offers),
 'sandbox', (SELECT json_build_object('pilot',count(*) FILTER(WHERE merchant_id='pilot'),
     'other',count(*) FILTER(WHERE merchant_id<>'pilot'),'pending',count(*) FILTER(WHERE state IN ('created','processing')
         OR (refund_requested_at IS NOT NULL AND demo_refund_at IS NULL)),
     'renew', count(*) FILTER(WHERE demo_renew AND state='approved' AND demo_refund_at IS NULL AND demo_expired_at IS NULL)) FROM sandbox_checkouts),
 'legacy',json_build_object('simulated',(SELECT count(*) FROM subscription_payments),
     'active',(SELECT count(*) FROM workspace_subscriptions WHERE expires_at>now()),
     'events',(SELECT count(*) FROM flitt_test_events)),
 'credits', (SELECT json_build_object('orders',count(*),'pending',count(*) FILTER(WHERE state IN ('queued','created','processing')),
     'auto',(SELECT count(*) FROM sandbox_credit_settings WHERE enabled),
     'holds',(SELECT count(*) FROM reel_credit_reservations)) FROM sandbox_credit_orders),
 'audit',json_build_object('usage',(SELECT count(*) FROM model_usage),'admin',(SELECT count(*) FROM admin_actions),
     'ledger',(SELECT count(*) FROM visual_credit_ledger),'purchases',(SELECT count(*) FROM visual_credit_ledger WHERE fund='purchase' AND delta>0)),
 'zernio', (SELECT json_build_object('fb',count(*) FILTER(WHERE channel='facebook'),
     'ig',count(*) FILTER(WHERE channel='instagram'),'li',count(*) FILTER(WHERE channel='linkedin'),
     'profiles',(SELECT count(*) FROM social_provider_profiles WHERE provider='zernio')) FROM links),
 'direct',json_build_object('fb',(SELECT count(*) FROM facebook_spaces WHERE page IS NOT NULL AND owner_id IS NOT NULL),
     'ig',(SELECT count(*) FROM ig_trial_connections),'ga',(SELECT count(*) FROM ga_connections),
     'review',(SELECT count(*) FROM facebook_spaces WHERE expires_at>now())),
 'jobs',json_build_object('brand',(SELECT count(*) FROM brand_discovery_sessions WHERE status IN ('running','queued')),
     'strategy',(SELECT count(*) FROM social_strategies WHERE status IN ('running','queued')),
     'week',(SELECT count(*) FROM weekly_planning_runs WHERE status IN ('running','queued')),
     'posts',(SELECT count(*) FROM weekly_post_batches WHERE status IN ('running','queued'))),
 'media',json_build_object('images',(SELECT count(*) FROM visual_generations WHERE status='pending'),
     'reel',(SELECT count(*) FROM reel_jobs WHERE state IN ('queued','directing','render','rendering','unknown') OR inspection IN ('queued','running')),
     'video',(SELECT count(*) FROM weekly_video_production WHERE state IN ('pending','waiting')),
     'upload',(SELECT count(*) FROM brand_video_uploads WHERE state<>'failed')),
 'publishing',json_build_object('direct',(SELECT count(*) FROM direct_channel_jobs WHERE state IN ('preparing','waiting','publishing','processing','unknown') OR (state='draft' AND scheduled_at IS NOT NULL)),
     'fb',(SELECT count(*) FROM facebook_posts WHERE status IN ('sending','scheduled','unknown')),
     'schedules',(SELECT count(*) FROM social_content_schedules s WHERE NOT EXISTS
       (SELECT 1 FROM social_content_schedule_events e WHERE e.schedule_id=s.id AND e.event_type='cancelled')
        AND NOT EXISTS(SELECT 1 FROM social_publish_attempts a JOIN social_publish_results r ON r.attempt_id=a.id
           WHERE a.schedule_id=s.id AND r.status='published'))),
 'receipts',json_build_object('direct',(SELECT count(*) FROM direct_channel_jobs WHERE state='published'),
     'fb',(SELECT count(*) FROM facebook_posts WHERE status='published'),'provider',(SELECT count(*) FROM social_publish_results WHERE status='published'),
     'unknown',(SELECT count(*) FROM social_publish_attempts a LEFT JOIN social_publish_results r ON a.id=r.attempt_id
       WHERE r.id IS NULL OR r.status='unknownOutcome'))
);
COMMIT;"""


def require(condition):
    if not condition:
        raise ValueError()


def sha(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def digests(values):
    return ",".join("'" + sha(v) + "'" for v in values if v)


def inspect(env, query):
    members = env.get("UNDA_BETA_MEMBER_IDS", "").split(",")
    valid = all(re.fullmatch(r"[A-Za-z0-9_.:-]{1,256}", v) for v in members)
    hashes = digests(members) if valid else ""
    admins = digests(x.strip().lower() for x in env.get("UNDA_ADMIN_EMAILS", "").split(","))
    pilot = sha(env.get("META_TRIAL_OWNER_ID", ""))
    settings = dict(closed=int(env.get("UNDA_ACCESS_MODE")=="closed-beta"), listed=len(set(members)) if valid else 0,
                    sandbox=int(env.get("BILLING_MODE")=="flitt-sandbox"), publish=int(env.get("SOCIAL_PUBLISHING_ENABLED")=="true"))
    data = json.loads(query(SQL.format(members=hashes, admins=admins, pilot=pilot), timeout=18))
    require(type(data) is dict and len(data) == 16)
    for name, fields in data.items():
        require("'" + name + "'" in SQL and isinstance(fields, dict))
        require(all("'" + k + "'" in SQL and type(v) is int and v >= 0 for k,v in fields.items()))
    return dict(config=settings,**data)


def wrapper():
    # Verify the exact helper bytes before use. Never import from the caller's PATH.
    path = Path(__file__).resolve().with_name("release-offers.py")
    require(path.resolve() == path and path.is_file())
    source = path.read_bytes()
    require(hashlib.sha256(source).hexdigest() == WRAPPER)
    module = types.ModuleType("diagnostic_wrapper")
    module.__file__ = str(path)
    exec(compile(source, str(path), "exec"), module.__dict__)
    return module


def main():
    os.environ["PATH"] = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    os.umask(0o077)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    require(len(sys.argv) == 1)
    require(os.geteuid() == 0 and os.environ.get("SUDO_USER") == "ubuntu")
    require(socket.gethostname().split(".")[0] == "unda-prod-01")
    r = wrapper()
    require(r.working(r.WEB) == r.ROOT / BASE)
    pid = r.show(r.WEB.name, "MainPID")
    result = inspect(r.environment(), r.sql)
    require(pid == r.show(r.WEB.name, "MainPID") and r.working(r.WEB) == r.ROOT / BASE)
    for key, values in result.items():
        print(json.dumps({key: values}, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    try:
        code = main()
    except Exception:
        print('{"error":true}')
        code = 1
    sys.exit(code)
