#!/bin/bash
# Read-only Facebook initiation diagnostic. Never emit OAuth values or identifiers.
set -euo pipefail
exec sudo python3 -I - <<'PY'
import importlib.util,os,re,socket,sys,resource,pwd,subprocess
from pathlib import Path
resource.setrlimit(resource.RLIMIT_CORE,(0,0))
if os.geteuid()!=0 or os.environ.get('SUDO_USER')!='ubuntu' or socket.gethostname().split('.')[0]!='unda-prod-01':
    sys.exit(1)
os.environ['PATH']='/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
spec=importlib.util.spec_from_file_location('release',Path.cwd()/'release-offers.py')
r=importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
head=r.git('rev-parse','HEAD').decode().strip()
for f in ('f','release-offers.py'):
    r.require((Path.cwd()/f).read_bytes()==r.blob(head,f),'local change')
live=r.working(r.WEB)
r.validate(live)
print('Release',live.name)
print('Pilot attempts UTC, channel, state, elapsed ms, context')
print(r.sql("""BEGIN READ ONLY;
SELECT to_char(i.created_at AT TIME ZONE 'UTC','HH24:MI:SS'),requested_channel,flow_step,
round(extract(epoch FROM i.updated_at-i.created_at)*1000),provider_context_ciphertext IS NOT NULL
FROM social_connection_intents i JOIN brands b ON b.id=i.brand_id
WHERE i.created_at>now()-interval '4 hours' AND EXISTS (SELECT 1 FROM sandbox_checkouts c
WHERE c.workspace_id=b.workspace_id AND c.merchant_id='pilot' AND c.state='approved')
ORDER BY i.created_at DESC LIMIT 12; COMMIT;"""))
print('FB status | named UNDA | native reference | same brand | same workspace | count')
print(r.sql("""BEGIN READ ONLY;
WITH target AS (
 SELECT i.brand_id,b.workspace_id FROM social_connection_intents i JOIN brands b ON b.id=i.brand_id
 WHERE i.requested_channel='facebook' AND i.created_at>now()-interval '4 hours'
 AND EXISTS (SELECT 1 FROM sandbox_checkouts c WHERE c.workspace_id=b.workspace_id
 AND c.merchant_id='pilot' AND c.state='approved')
 ORDER BY i.created_at DESC LIMIT 1
)
SELECT coalesce(x.connection_status,'unknown'),
 coalesce(a.display_name,'') ILIKE '%unda%' OR coalesce(a.username,'') ILIKE '%unda%' OR coalesce(a.display_name,'') LIKE '%უნდა%',
 a.native_account_ref IS NOT NULL,a.brand_id=t.brand_id,b.workspace_id=t.workspace_id,count(*)
FROM social_publishing_accounts a JOIN brands b ON b.id=a.brand_id CROSS JOIN target t
LEFT JOIN social_provider_account_bindings x ON x.publishing_account_id=a.id AND x.binding_status='active'
WHERE a.channel='facebook' GROUP BY 1,2,3,4,5;
SELECT 'GLOBAL_NATIVE_INDEX',indisunique,indisvalid FROM pg_index
 WHERE indexrelid=to_regclass('social_publishing_accounts_native_idx'); COMMIT;"""))
PY
