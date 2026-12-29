"""Read-only preparation for unda-prod-01, u32 or its u33 successor.

bash prep save       archive one new snapshot and prove both private restores
bash prep status     verify the latest successful receipt and both archived files
bash prep payments   read aggregate application payment counts, without archiving

No cutover, no service updates, no user exports, no password handling.
The two archives contain the DB, not operating-system keys or global roles.
"""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import resource
import secrets
import select
import shutil
import socket
import stat
import subprocess as sp
import sys
import tempfile
import time
import types

BASE = "1be974e500b62021dbb1e85e06d1bf7fd2b39b1e"
WRAPPER = "a18dc57b60ddcb6b3979014124a83cab12e13eb270eb3666c87e36435c064e5c"
MIGRATIONS = "5b55e72ddc9c12248244ce8b5aa5829b03f7b3ad40a4a790eeaca27b161705e8"
ROOT = Path("/var/backups/unda-prep")
BEGIN = """BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path=pg_catalog,public;
SET LOCAL lock_timeout='4s';
SET LOCAL statement_timeout='120s';
SET LOCAL idle_in_transaction_session_timeout='900s';
SET LOCAL timezone='UTC';
"""
PAYMENTS = """SELECT json_build_object(
  'approved',count(*) FILTER(WHERE p.state='approved'),
  'tetri',coalesce(sum(o.amount) FILTER(WHERE p.state='approved'),0),
  'refunded',count(*) FILTER(WHERE p.state='refunded'),
  'pending',count(*) FILTER(WHERE p.state='pending'),
  'partial',count(*) FILTER(WHERE p.state='partial'),
  'review',count(*) FILTER(WHERE p.state='review'),
  'refundDue',(SELECT count(*) FROM personal_offers WHERE status='refund_pending'),
  'offerOpen',(SELECT count(*) FROM personal_offers WHERE status IN ('processing','review')),
  'sandboxOpen',(SELECT count(*) FROM sandbox_checkouts WHERE state IN ('created','processing')
      OR (refund_requested_at IS NOT NULL AND demo_refund_at IS NULL)),
  'creditOpen',(SELECT count(*) FROM sandbox_credit_orders WHERE state IN ('queued','created','processing')))
FROM offer_payments p JOIN personal_offers o ON o.id=p.offer_id;"""
TABLES = """SELECT json_agg(relname ORDER BY relname COLLATE "C") FROM pg_class
WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p');"""
META = r"""SELECT json_build_array(
    count(*), max(name COLLATE "C"),
    encode(sha256(convert_to(string_agg(name,E'\n' ORDER BY name COLLATE "C"),'UTF8')),'hex'),
    encode(sha256(convert_to(string_agg(row_to_json(m)::text,E'\n' ORDER BY name COLLATE "C"),'UTF8')),'hex'))
FROM public.schema_migrations m;"""
CORE = r"""SELECT json_build_array(
 count(*) FILTER (WHERE name !~ '^(0025|0026|0039)_[a-z0-9_]+[.]sql$'),
 encode(sha256(convert_to(string_agg(name,E'\n' ORDER BY name COLLATE "C")
      FILTER (WHERE name !~ '^(0025|0026|0039)_[a-z0-9_]+[.]sql$'),'UTF8')),'hex'),
 count(DISTINCT left(name,4))) FROM public.schema_migrations;"""


def exact(meta, core):
    return (len(meta)==4 and 57<=meta[0]<=60 and meta[1]=='0060_brand_materials.sql'
            and core==[57,MIGRATIONS,meta[0]] and all(re.fullmatch('[a-f0-9]{64}',x) for x in meta[2:]))


def require(ok):
    if not ok:
        raise ValueError("guard")


def counts(tables):
    require(len(tables)>90 and all(re.fullmatch(r"[a-z][a-z0-9_]*", t) for t in tables))
    return "SELECT json_object_agg(k,v) FROM (VALUES " + ",".join(
        "('%s',(SELECT count(*) FROM public.\"%s\"))" % (t,t) for t in tables) + ") a(k,v);"


def dump_hash(stream):
    h = hashlib.sha256()
    for piece in iter(lambda: stream.read(1024 * 1024), b""):
        h.update(piece)
    return h.hexdigest()


def read_facts(ask):
    tables = ask(TABLES)
    metadata = ask(META)
    core=ask(CORE)
    if not exact(metadata,core):
        print("LEDGER", int(metadata[0]), int(core[0]), int(core[2]), "matches",int(core[1]==MIGRATIONS),file=sys.stderr,flush=True)
        raise ValueError('migration ledger')
    totals = ask(counts(tables))
    payments = ask(PAYMENTS)
    require(all(type(v) is int and v>=0 for v in [*totals.values(), *payments.values()]))
    return dict(rows=totals, migrations=metadata, core=core, payments=payments)


def clean_facts(facts):
    require(all(n==(facts["migrations"][0] if k=="schema_migrations" else 0) for k,n in facts["rows"].items()))


def child(pg):
    """Only in systemd's unprivileged private namespace. stdin/full, stdout/empty."""
    require(os.getuid()!=0)
    os.umask(0o077)
    pg = Path(pg)
    port = '55472'
    with tempfile.TemporaryDirectory(prefix='unda-empty.',dir='/tmp') as td:
        sock = Path(td)
        data = sock / 'db'
        connection = ['-U','unda','-h',str(sock),'-p',port,'-w']
        def run(*args, **kwargs):
            kwargs.setdefault("stdout", sp.PIPE)
            if "input" not in kwargs: kwargs.setdefault('stdin',sp.DEVNULL)
            return sp.run([pg/args[0],*args[1:]],check=True,stderr=sp.DEVNULL,timeout=540,**kwargs).stdout
        def query(db,query):
            return run('psql',*connection,'-XqAt','-v','ON_ERROR_STOP=1','-d',db,input=query.encode()).decode().strip()
        def facts(db):
            return read_facts(lambda sql: json.loads(query(db,BEGIN+sql+'\nROLLBACK;')))
        def restore(name,stream):
            run('pg_restore',*connection,'--exit-on-error','--single-transaction','--no-owner',
                '--no-privileges','--no-tablespaces','--no-subscriptions','--no-publications',
                '-d',name,stdin=stream)
        run('initdb','-D',data,'-U','unda','--auth-local=peer','--auth-host=reject','--locale=C.UTF-8',
            '--encoding=UTF8','--no-sync')
        try:
            run('pg_ctl','-D',data,'-w','-l',data/'tmp.log','-t','45','-o',
                "-F -p "+port+" -k "+str(sock)+" -c listen_addresses='' -c shared_buffers=32MB -c jit=off",'start')
            require(query('postgres','SHOW data_directory;') == str(data))
            require(query('postgres','SHOW listen_addresses;') == '')
            for db in ('fulltest','blank','blanktest'):
                query('postgres','CREATE DATABASE '+db+' TEMPLATE template0')
            restore('fulltest',sys.stdin.buffer)
            restored = facts('fulltest')
            flags = [*connection,'--no-owner','--no-privileges','--no-subscriptions','--no-publications','--no-tablespaces']
            # The empty DB never receives business rows or data-dependent sequence values.
            for part in (['--schema-only'],['--data-only','-t','public.schema_migrations']):
                sql=run('pg_dump',*flags,*part,'-d','fulltest')
                run('psql',*connection,'-XqAt','-v','ON_ERROR_STOP=1','-d','blank',input=sql)
            with tempfile.TemporaryFile(dir=sock) as clean:
                run('pg_dump',*flags,'-Fc','-d','blank',stdout=clean)
                clean.seek(0)
                restore('blanktest',clean)
                checked = facts('blanktest')
                clean_facts(checked)
                require(checked['migrations']==restored['migrations'] and checked['rows'].keys()==restored['rows'].keys())
                clean.seek(0)
                clean_sha = dump_hash(clean)
                clean.seek(0)
                shutil.copyfileobj(clean,sys.stdout.buffer)
                sys.stdout.buffer.flush()
        finally:
            if (data/'postmaster.pid').exists():
                run('pg_ctl','-D',data,'-w','-t','45','-m','fast','stop')
    print('CHECKED '+json.dumps([restored,clean_sha],separators=(',',':')),file=sys.stderr,flush=True)


def child_code():
    import inspect
    src = 'import os,sys,re,tempfile,subprocess as sp,hashlib,json,shutil\nfrom pathlib import Path\n'
    for k in ('BEGIN','MIGRATIONS','META','CORE','TABLES','PAYMENTS'):
        src += k+'='+repr(globals()[k])+'\n'
    src += '\n'.join(inspect.getsource(f) for f in (require,counts,dump_hash,exact,read_facts,clean_facts,child))
    return src + '\nchild(sys.argv[1])\n'


def snapshot(pg, full, app, **identity):
    # Hold the source snapshot only while counting and dumping. No write transaction.
    with tempfile.TemporaryFile() as err, sp.Popen([*app,pg/'psql','-XqAt','-w','-v','ON_ERROR_STOP=1','-v','VERBOSITY=sqlstate','-d','unda'],
                  cwd='/',stdin=sp.PIPE,stdout=sp.PIPE,stderr=err,**identity) as db:
        def ask(sql):
            global phase
            phase={META:'migrations',CORE:'core',TABLES:'tables',PAYMENTS:'payment'}.get(sql,
                  'snapshot_id' if 'pg_export_snapshot' in sql else 'counts')
            db.stdin.write(sql.encode()+b'\n')
            db.stdin.flush()
            require(select.select([db.stdout],[],[],150)[0])
            line=db.stdout.readline(65536)
            if not line:
                err.seek(0)
                state=re.search(rb'ERROR:\s+([0-9A-Z]{5})\b',err.read())
                if state: print('PREP SQLSTATE', state[1].decode(),flush=True)
            return json.loads(line)
        try:
            snap = ask(BEGIN+"SELECT to_json(pg_export_snapshot());")
            require(re.fullmatch(r'[A-F0-9]{8}-[A-F0-9]{8}-[0-9]+',snap))
            facts = read_facts(ask)
            global phase
            phase='dump'
            with full.open('xb') as stream:
                sp.run([*app,pg/'pg_dump','-w','-Fc','--snapshot='+snap,'--lock-wait-timeout=4s',
                        '-d','unda'],timeout=600,cwd="/",check=True,stdin=sp.DEVNULL,stdout=stream,stderr=sp.DEVNULL,**identity)
                os.fsync(stream.fileno())
            return facts
        finally:
            db.stdin.close()
            try:
                db.wait(timeout=10)
            except sp.TimeoutExpired:
                db.kill()
                db.wait()


def safe(path,directory=False):
    st=path.lstat()
    require(path.resolve()==path and st.st_uid==0 and
            ((directory and stat.S_ISDIR(st.st_mode) and stat.S_IMODE(st.st_mode)==0o700) or
            (not directory and stat.S_ISREG(st.st_mode) and stat.S_IMODE(st.st_mode)==0o600 and st.st_nlink==1)))


def archive_hash(path):
    safe(path)
    with path.open('rb') as f:
        require(f.read(5)==b'PGDMP')
        f.seek(0)
        return dump_hash(f)


def rehearsal(pg, full, blank, facts):
    # Root retains the archive files. The throwaway service receives only two
    # open descriptors, no production environment and no DB/network access.
    command=['systemd-run','--quiet','--wait','--pipe','--collect','--no-ask-password',
             '--uid=unda','--gid=unda','--working-directory=/tmp']
    for restriction in ('PrivateNetwork=yes','PrivateTmp=yes','NoNewPrivileges=yes',
                        'ProtectSystem=strict','ProtectHome=yes','PrivateDevices=yes',
                        'InaccessiblePaths=/run/postgresql','RestrictAddressFamilies=AF_UNIX',
                        'RuntimeMaxSec=1200','UMask=0077','LimitCORE=0'):
        command.extend(['-p',restriction])
    command.extend(['/usr/bin/env','-i','HOME=/tmp','PATH='+os.environ['PATH'],'LANG=C.UTF-8','USER=unda',
                    'LOGNAME=unda','/usr/bin/python3','-I','-B','-c',child_code(),str(pg)])
    with full.open('rb') as src, blank.open('xb') as dst:
        result=sp.run(command,stdin=src,stdout=dst,stderr=sp.PIPE,check=True,timeout=1240)
        os.fsync(dst.fileno())
    evidence=[s for s in result.stderr.splitlines() if s.startswith(b'CHECKED ')]
    require(len(evidence)==1)
    restored,target_sha=json.loads(evidence[0][8:])
    require(restored==facts and archive_hash(blank)==target_sha)
    return target_sha


def wrapper():
    path=Path(__file__).resolve().with_name('release-offers.py')
    require(path.resolve()==path and path.is_file())
    source=path.read_bytes()
    require(hashlib.sha256(source).hexdigest()==WRAPPER)
    module=types.ModuleType('prep_helper')
    module.__file__=str(path)
    exec(compile(source,str(path),'exec'),module.__dict__)
    return module


def live(r):
    active=r.working(r.WEB)
    r.validate(active)
    prior=active.name==BASE[:12]
    receipt=r.BACKUPS/(('unda-u32-' if prior else 'unda-u33-')+active.name)
    safe(receipt,True)
    commit=receipt/'commit'
    require(commit.resolve()==commit and commit.is_file() and commit.stat().st_uid==0)
    sha=commit.read_text().strip()
    require(re.fullmatch('[0-9a-f]{40}',sha) and active.name==sha[:12] and (not prior or sha==BASE))
    require(int(r.show(r.WEB.name,'MainPID'))>1)
    return sha


def sync_dir(folder):
    fd=os.open(folder,os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def show_payments(p):
    for values in (('approved','tetri','refunded'),('pending','partial','review','refundDue','offerOpen'),
                   ('sandboxOpen','creditOpen')):
        print('PREP', ' '.join(k+'='+str(int(p[k])) for k in values),flush=True)


def verify(path):
    safe(path,True)
    receipt=path/'proof.json'
    safe(receipt)
    proof=json.loads(receipt.read_bytes())
    require(proof["verified"] is True and exact(proof["facts"]["migrations"],proof["facts"]["core"]))
    for f in ('full','clean'):
        require(archive_hash(path/(f+'.dump'))==proof[f])
    return proof


def report(path):
    proof=verify(path)
    rows=proof['facts']['rows']
    print('PREP VERIFIED',path.name,'archive_sha256',proof['full'][:16])
    print('PREP RESTORED',len(rows),'tables',rows['auth_user'],'users',rows['brands'],'brands',rows['model_usage'],'usage')
    print('PREP CLEAN_RESTORED through=0060 migrations=%d app_rows=0' % rows['schema_migrations'])
    show_payments(proof['facts']['payments'])


def stage():
    global phase
    phase='release'
    r=wrapper()
    sha=live(r)
    if mode=='payments':
        show_payments(json.loads(r.sql(BEGIN+PAYMENTS+'\nROLLBACK;')))
        return
    phase='directory'
    if mode=='save':
        ROOT.mkdir(mode=0o700,exist_ok=True)
    safe(ROOT,True)
    if mode=='status':
        phase='receipt'
        latest=max(p for p in ROOT.iterdir() if re.fullmatch(r'v[0-9]{19}-[0-9a-f]{8}',p.name))
        report(latest)
        return
    phase='postgres'
    version=int(r.sql('SHOW server_version_num;'))//10000
    require(14<=version<=19)
    pg=Path('/usr/lib/postgresql')/str(version)/'bin'
    require(all((pg/p).is_file() for p in ('pg_dump','pg_restore','psql','pg_ctl','initdb')))
    # Both authentication/authorization and all app tables must belong to this DB.
    size=int(r.sql("""SELECT pg_database_size(current_database())
       WHERE current_database()='unda' AND current_user='unda'
         AND NOT EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
         WHERE n.nspname NOT IN ('public','information_schema') AND n.nspname NOT LIKE 'pg_%'
           AND c.relkind IN ('r','p','m','f'));"""))
    phase='capacity'
    require(size>0 and min(shutil.disk_usage(p).free for p in (ROOT,'/tmp'))>max(3*1024**3,4*size+1024**3))
    stamp='v'+str(time.time_ns())+'-'+secrets.token_hex(4)
    work=Path(tempfile.mkdtemp(dir=ROOT,prefix='.unverified-'))
    safe(work,True)
    full=work/'full.dump'
    clean=work/'clean.dump'
    phase='snapshot'
    print('PREP READ_ONLY_SNAPSHOT',sha[:12],flush=True)
    import pwd
    owner=pwd.getpwnam('unda')
    require(owner.pw_uid>0 and owner.pw_gid>0)
    env=dict(USER='unda', LOGNAME='unda', LANG='C.UTF-8', HOME=owner.pw_dir,
             PATH=os.environ['PATH'], PGOPTIONS='-c default_transaction_read_only=on')
    facts=snapshot(pg,full,[],user=owner.pw_uid,group=owner.pw_gid,extra_groups=[],env=env)
    phase='archive'
    full_sha=archive_hash(full)
    print('PREP FULL_ARCHIVED',full.stat().st_size,'bytes',flush=True)
    phase='private_rehearsal'
    clean_sha=rehearsal(pg,full,clean,facts)
    phase='receipt'
    require(live(r)==sha)
    proof=dict(release=sha,version=version,full=full_sha,clean=clean_sha,
               facts=facts,verified=True,verified_utc=int(time.time()))
    with (work/'proof.json').open('x') as receipt:
        json.dump(proof,receipt,sort_keys=True)
        receipt.flush()
        os.fsync(receipt.fileno())
    verify(work)
    sync_dir(work)
    target=ROOT/stamp
    require(not os.path.lexists(target))
    work.rename(target)
    sync_dir(ROOT)
    report(target)
    print('PREP LIVE_UNCHANGED',flush=True)


if __name__=='__main__':
    phase='guard'
    try:
        os.environ['PATH']='/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
        os.umask(0o077)
        resource.setrlimit(resource.RLIMIT_CORE,(0,0))
        require(os.geteuid()==0 and os.environ.get('SUDO_USER')=='ubuntu')
        require(socket.gethostname().split('.')[0]=='unda-prod-01')
        require(len(sys.argv)==2 and sys.argv[1] in ('payments','save','status'))
        mode=sys.argv[1]
        with open('/run/lock/unda-public.lock','a') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            stage()
    except Exception as exc:
        tb=exc.__traceback__
        paths=[]
        while tb:
            if tb.tb_frame.f_code.co_filename==__file__: paths.append(tb.tb_lineno)
            tb=tb.tb_next
        print('PREP STOP',phase,type(exc).__name__,paths,flush=True)
        if isinstance(exc,sp.CalledProcessError):
            print('PREP CODE',int(exc.returncode))
            if phase=='private_rehearsal':
                lines=(exc.stderr or b'').splitlines()
                print('PREP CHILD LINES',[int(x) for s in lines for x in re.findall(rb'File "<string>", line ([0-9]+)',s)][:8])
                print('PREP STDERR FLAGS',[int(any(t in s for s in lines)) for t in
                    (b'initdb',b'pg_ctl',b'pg_restore',b'pg_dump',b'psql',b'permission denied',b'Failed to')])
        sys.exit(1)
