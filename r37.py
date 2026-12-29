"""Read-only quality audit for the pilot brand, no raw customer or model data."""
from pathlib import Path
import importlib.util
import os
import socket
import json
import re
import sys
if __name__ != "__main__" or socket.gethostname().split(".")[0]!="unda-prod-01" or os.geteuid()!=0 or os.environ.get("SUDO_USER")!="ubuntu":
    sys.exit(1)
spec=importlib.util.spec_from_file_location("studio", Path(__file__).with_name("u37.py"))
u=importlib.util.module_from_spec(spec)
spec.loader.exec_module(u)
query="""BEGIN READ ONLY;
SET LOCAL statement_timeout='4s';
WITH sessions AS (
 SELECT d.id,d.revision,d.step,d.status,
    jsonb_array_length(d.payload#>'{understanding,offers}') offer_count
 FROM brand_discovery_sessions d
 JOIN bog_plan_access a ON a.owner_id=d.owner_user_id AND a.enabled AND a.divisor=100
 JOIN facebook_spaces f ON f.owner_id=d.owner_user_id AND f.brand_id=d.brand_id
 JOIN ig_trial_connections g ON g.owner_id=f.owner_id AND g.brand_id=f.brand_id AND g.page_id=f.page->>'id'
 WHERE d.revision=3 AND d.status<>'confirmed' AND lower(f.page->>'name')='rodo'
 AND lower(g.account->>'username')='rodo.tools' AND f.expires_at IS NULL
 AND d.updated_at > now()-interval '4 hours'
)
SELECT json_build_object('n',count(*),'rows',json_agg(json_build_array(s.status,s.step,s.offer_count,
 (SELECT json_agg(json_build_array(m.step,m.duration_ms,m.usage->>'output_tokens',m.validation_errors) ORDER BY m.created_at)
    FROM brand_discovery_model_runs m WHERE m.session_id=s.id AND m.revision=s.revision AND
    (m.step IN ('buyer_decision','envelope','profiles','presentation') OR jsonb_array_length(m.validation_errors)>0))
)))::text FROM sessions s;
COMMIT;"""
def reason(e):
    if not isinstance(e,str):
        return 'invalid'
    if re.fullmatch(r'output(?:\.\w+|\[\d+\])+: (?:invalid text length|invalid item count|invalid enum|required|expected array|expected string)',e,flags=re.ASCII):
        return e[:95]
    for code in ('Finish the clipped sentence','Unknown offerKey','Unknown priceId','Price belongs to a different offer','Duplicate offer','Reference the observed price','Missing offerKeys','Review observed prices','Invalid JSON'):
        if e.startswith(code):
            if code.startswith("Finish") and re.fullmatch(r'Finish the clipped sentence in [a-zA-Z]+ without changing the analysis\.',e):
                return 'clipped: '+e.split(' ')[5]
            return code
    if e.startswith('{'):
        try:
            k=json.loads(e)['kind']
            if k in ['timeout','rate_limit','incomplete','invalid_output','provider','network','lost_lease','unknown']:
                return k
        except Exception:
            pass
    return 'other'
def name(x):
    return x if isinstance(x,str) and re.fullmatch('[a-z_]{1,30}',x) else '-'
try:
    stats=json.loads(u.r.sql(query))
    if stats["n"]!=1:
        sys.exit("No unique pilot study")
    state,step,count,rows=stats['rows'][0]
    print("PILOT",name(state),name(step),"offers",int(count or 0))
    for stage,duration,tokens,errors in (rows or [])[-15:]:
        print(name(stage),round(int(duration)/1000),'sec',int(tokens or 0),'out',list(dict.fromkeys(reason(e) for e in errors))[:4] if errors else 'passed')
except Exception as e:
    sys.exit('Audit unavailable: '+type(e).__name__)

