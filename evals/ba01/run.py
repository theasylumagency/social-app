"""Independent two-step analysis. Standard library only. Python 3.9+.
Use 'python3 run.py check', then 'python3 run.py run' once in a private working directory.
Keys via environment only. No production data, publishing, tools, or browsing. Never print headers.
"""
import concurrent.futures as cf
import datetime as dt
import hashlib, json, os, random, sys, time
from pathlib import Path
from urllib.request import Request, build_opener, HTTPRedirectHandler, ProxyHandler
from urllib.error import HTTPError
P=Path(__file__).resolve().parent
D=P/'answers'
models={'T0':'gpt-5.6-terra','T1':'gpt-5.6-terra','A':'gpt-6.3-astra','O':'claude-opus-5-6'}
class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,*args,**kw): return None

def read(f):
    return (P/f).read_text(encoding='utf-8')
def hash256(x): return hashlib.sha256(x).hexdigest()
def verify():
    for row in read('preregister.sha256').splitlines():
        sha,name=row.split()
        if hash256((P/name).read_bytes())!=sha: raise RuntimeError('trial file changed')
def tobytes(x):return json.dumps(x,ensure_ascii=False,separators=(',',':')).encode()
def caseinput(v,case,prior=None):
    system=read('old.txt').strip()+'\n\n'
    if v!='T0': system+=read('extra.txt').strip()+'\n\n'
    system+=read('format.txt').strip()
    msg=[dict(role='user',content=case['first'])]
    if prior is not None:
        msg.extend([dict(role='assistant',content=prior),
          dict(role='user',content=case['later']+'\nგანაახლე დასკვნა იმავე ფორმით. მიუთითე, რა შეიცვალა ან დადასტურდა.')])
    return system,msg

def call(v,system,msg):
    model=models[v]
    cl=v=='O'
    headers={'Content-Type':'application/json'}
    if cl:
        url='https://api.anthropic.com/v1/messages'
        headers.update({'anthropic-version':'2023-06-01','x-api-key':os.environ['ANTHROPIC_API_KEY']})
        payload=dict(model=model,system=system,messages=msg,max_tokens=1800)
    else:
        url='https://api.openai.com/v1/responses'
        headers['Authorization']='Bearer '+os.environ['OPENAI_API_KEY']
        payload=dict(model=model,instructions=system,input=msg,reasoning={'effort':'low'},max_output_tokens=1800,store=False)
    start=time.monotonic()
    req=Request(url,data=tobytes(payload),headers=headers,method='POST')
    with build_opener(ProxyHandler({}),NoRedirect()).open(req,timeout=140) as resp:
        result=json.load(resp)
    if cl:
        ok=result.get('stop_reason')=='end_turn'
        text='\n'.join(r['text'] for r in result['content'] if r['type']=='text').strip()
    else:
        ok=result.get('status')=='completed'
        text='\n'.join(t['text'] for r in result['output'] if r.get('type')=='message' for t in r.get('content',[]) if t.get('type')=='output_text').strip()
    name=result.get('model','')
    return dict(complete=bool(ok and text and (name==model or name.startswith(model+'-'))),actual=name,
       text=text,elapsed_s=round(time.monotonic()-start,3),
       input_tokens=result.get('usage',{}).get('input_tokens'),output_tokens=result.get('usage',{}).get('output_tokens'))
def path(v,c,s):return D/(v+'-'+c['id']+'-'+str(s)+'.json')
def ask(v,c,s):
    dest=path(v,c,s)
    if dest.exists():return json.loads(dest.read_text()).get('complete',False)
    prev=None
    if s==2:
        first=json.loads(path(v,c,1).read_text())
        if not first['complete']: return False
        prev=first['text']
    instructions,messages=caseinput(v,c,prev)
    row=dict(variant=v,requested=models[v],case=c['id'],stage=s,time=dt.datetime.now(dt.timezone.utc).isoformat(),
        input_sha256=hash256(tobytes([instructions,messages])))
    lock=dest.with_suffix('.pending')
    if lock.exists():print('PENDING',dest.name,flush=True);return False
    lock.touch(exist_ok=False)
    try: row.update(call(v,instructions,messages))
    except HTTPError as e:
        print('HTTP',dest.stem,e.code,flush=True)
        lock.unlink()
        return False
    except Exception as e:
        print('UNCERTAIN',dest.stem,type(e).__name__,flush=True)
        return False
    with dest.open('xb') as f:
        f.write(tobytes(row));f.flush();os.fsync(f.fileno())
    lock.unlink()
    print('OK' if row['complete'] else 'CHECK',dest.stem,row['input_tokens'],row['output_tokens'],flush=True)
    return row['complete']

def main():
    os.umask(0o077)
    verify()
    cases=json.loads(read('cases.json'))
    keys={k:bool(os.getenv(k,'').strip()) for k in ('OPENAI_API_KEY','ANTHROPIC_API_KEY')}
    print('READY',len(cases),len(models),'OPENAI',int(keys['OPENAI_API_KEY']),'CLAUDE',int(keys['ANTHROPIC_API_KEY']),flush=True)
    if sys.argv[1:]!=['run']:return
    if not all(keys.values()): raise SystemExit('credentials missing')
    D.mkdir(exist_ok=True,mode=0o700)
    with cf.ThreadPoolExecutor(max_workers=3) as ex:
        for step in [1,2]:
            jobs=[(v,c,step) for c in cases for v in models]
            random.Random(27122026+step).shuffle(jobs)
            def do(args): return ask(*args)
            for idx in range(0,len(jobs),3):
                status=list(ex.map(do,jobs[idx:idx+3]))
                if not all(status):raise SystemExit('INCOMPLETE')
            print('STAGE',step,'DONE',flush=True)
    print('COMPLETE 32',flush=True)
if __name__=='__main__':main()
