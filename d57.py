"""Read only scheduled format counts and validation categories of one RODO week revision."""
import importlib.util
import json
import os
from pathlib import Path
import re
import socket
os.environ["PATH"]="/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
os.umask(0o077)
if os.geteuid()!=0 or os.environ.get("SUDO_USER")!="ubuntu" or socket.gethostname().split(".")[0]!="unda-prod-01":
    raise SystemExit("wrong host")
spec=importlib.util.spec_from_file_location("weekly_release",Path(__file__).resolve().with_name("u57.py"))
u=importlib.util.module_from_spec(spec)
spec.loader.exec_module(u)
if u.r.working(u.r.WEB)!=u.r.ROOT/"e0093497111a": raise SystemExit("wrong release")
sql="""BEGIN READ ONLY;
SET LOCAL statement_timeout='5s';
WITH scope AS (SELECT r.id,b.payload AS x,b.status FROM weekly_planning_runs r
JOIN brand_profiles p ON p.brand_id=r.brand_id
JOIN weekly_post_batches b ON b.run_id=r.id
WHERE lower(p.website) IN ('https://rodo.ge/','https://rodo.ge','rodo.ge') AND NOT p.archived
 AND r.week_start='2026-12-28' AND r.version=2),
sample AS (SELECT * FROM scope WHERE (SELECT count(*) FROM scope)=1)
SELECT jsonb_build_object('status',status,
'saved',jsonb_array_length(x#>'{scheduleProgress,posts}'),
'decisions',(SELECT jsonb_agg(jsonb_build_array(key,value->>'format',value->>'producer',value->>'date',value->>'share' IS NOT NULL) ORDER BY key)
 FROM jsonb_each(x#>'{editorial,selections}')),
'checks',(SELECT jsonb_agg(jsonb_build_array(t.elapsed,t.validation_errors) ORDER BY t.created_at) FROM
 (SELECT m.created_at,round(m.duration_ms/1000.0) AS elapsed,m.validation_errors FROM weekly_planning_model_runs m
 WHERE m.run_id=s.id AND m.step='post_schedule' ORDER BY m.created_at DESC LIMIT 10)t))
FROM sample s;
COMMIT;"""
raw=u.r.sql(sql)
if not raw: raise SystemExit("no unique match")
data=json.loads(raw)
def clean(s):
    out=re.sub(r"(?:https?://|www[.])\S+|[\w.-]+@[\w.-]+|[a-zA-Z0-9_-]{25,}", "[removed]", str(s))
    return re.sub(r"[^a-zA-Z0-9 .,:_?!/()+<>\[\]-]"," ",out).strip()[:180]
print("STATE",clean(data["status"]),"SAVED",data["saved"])
for values in data["decisions"] or []: print(*[clean(v)[:22] for v in values])
for elapsed,errors in data["checks"] or []:
    print("S",elapsed,"ERRORS",len(errors))
    for error in list(dict.fromkeys(errors))[:5]:
        print(clean(error))
