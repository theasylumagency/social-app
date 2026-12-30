"""Read only aggregated editorial and scheduling checks of one RODO week revision."""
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
spec=importlib.util.spec_from_file_location("weekly_release",Path(__file__).resolve().with_name("u58.py"))
u=importlib.util.module_from_spec(spec)
spec.loader.exec_module(u)
if u.r.working(u.r.WEB)!=u.r.ROOT/"4fc11f41ae2a": raise SystemExit("wrong release")
sql="""BEGIN READ ONLY;
SET LOCAL statement_timeout='5s';
WITH scope AS (SELECT r.id,b.payload AS x FROM weekly_planning_runs r
JOIN brand_profiles p ON p.brand_id=r.brand_id
JOIN weekly_post_batches b ON b.run_id=r.id
WHERE lower(p.website) IN ('https://rodo.ge/','https://rodo.ge','rodo.ge') AND NOT p.archived
 AND r.week_start='2026-12-28' AND r.version=2),
sample AS (SELECT *,x->'editorial' AS e FROM scope WHERE (SELECT count(*) FROM scope)=1)
SELECT jsonb_build_object('paused',x->'studioPause','copy',x->'copies'<>'{}'::jsonb,
'orders',(SELECT count(*) FROM weekly_planning_events v WHERE v.run_id=s.id AND v.kind='studio-order'),
'no_video',e->'videoPaused',
'notes',(SELECT count(*) FROM jsonb_array_elements(e->'ideas') a WHERE a->>'directorNote' IS NOT NULL),
'ideas',jsonb_array_length(e->'ideas'),
'offers',coalesce(jsonb_array_length(e->'sourceOffers'),0),
'first',(SELECT jsonb_agg(jsonb_build_array(key,
  (SELECT jsonb_agg(jsonb_build_array(a->>'date',a->>'ideaKey',a->>'format',(a->>'concept') ~ '(ახალ[ი ]*წ|საახალწ|მილოც)')) FROM jsonb_array_elements(value->'posts') a),
  e->'opinion'->>key IS NOT NULL,e->'assignment'->key->>'suggestion' IS NOT NULL,e->'assignment'->key->>'mandatory' IS NOT NULL,e->'replies' ? key)) FROM jsonb_each(e->'first')),
'final',(SELECT jsonb_agg(jsonb_build_array(a->>'creativeDirectionKey',e->'selections'->(a->>'creativeDirectionKey')->>'ideaKey',a->>'format',
  a#>>'{visual,kind}',a#>>'{visual,aspectRatio}',jsonb_array_length(a#>'{visual,frames}'),a#>>'{visual,source}',
  (a#>>'{visual,description}') ~ '(მეორე კადრ|მეორეში|ორ კადრ|ორი კადრ|ორივე კადრ)')) FROM jsonb_array_elements(x#>'{outline,posts}') a),
'claims',(SELECT jsonb_agg(jsonb_build_array(b->>'key',f->>'reason',f->>'component',
 (SELECT c->>'type' FROM jsonb_array_elements(b#>'{components,claims}') c WHERE c->>'id'=f->>'claimId' LIMIT 1))) FROM jsonb_array_elements(x->'ideaBank') b,
 jsonb_array_elements(b#>'{verdict,findings}') f WHERE b->>'key' IN ('c1','c2','c3','c4','c5')),
'last',(SELECT jsonb_build_array(m.prompt_version,jsonb_array_length(m.validation_errors)) FROM weekly_planning_model_runs m WHERE m.run_id=s.id AND m.step='post_schedule' ORDER BY m.created_at DESC LIMIT 1))
FROM sample s;
COMMIT;"""
raw=u.r.sql(sql)
if not raw: raise SystemExit("no unique match")
d=json.loads(raw)
def tag(v):
    return str(v) if re.fullmatch(r"[a-zA-Z0-9_:-]{1,25}", str(v)) else "?"
for k in ("paused","copy","orders","no_video","notes","ideas","offers","last","first","final","claims"):
    v=d[k]
    if k=="first":
        for channel,rows,peer,editor,mand,reply in v:
            print("FIRST",tag(channel),"peer",tag(peer),"editor",tag(editor),"mandatory",tag(mand),"reply",tag(reply))
            for row in rows or []: print(" ",*[tag(x) for x in row])
    elif k in ("final","claims"):
        for row in v or []: print(k,*[tag(x) for x in row])
    else: print(k,*[tag(x) for x in (v if isinstance(v,list) else [v])])
