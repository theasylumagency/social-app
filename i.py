"""Private launch. bash i on <one public IP>, bash i test, bash i off.
Use the OVH terminal to change the IP. Only the app virtual host is edited.
Every action stages and tests a fresh candidate, never restores stale site files.
"""
import base64,fcntl,hashlib,importlib.util,ipaddress,os,re,resource,shutil,signal,socket,sys,tempfile,time
from pathlib import Path
here=Path(__file__).resolve()
spec=importlib.util.spec_from_file_location('offers',here.with_name('release-offers.py'))
r=importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
need=r.require
page='scripts/gate/soon.html'
out=lambda *args: print(*args,flush=True)
def section(key,body):
    return '# BEGIN UNDA PRIVATE '+key+'\n'+body+'\n# END UNDA PRIVATE '+key+'\n'
def clean(data):
    for key in ('MAP','RULE'):
        pat=r'(?ms)^# BEGIN UNDA PRIVATE '+key+r'\n.*?^# END UNDA PRIVATE '+key+r'\n'
        data,n=re.subn(pat,'',data)
        need(n<=1,'duplicate gate')
    need('UNDA PRIVATE' not in data and 'unda_launch_' not in data,'conflicting gate')
    return data
def gated(old,ip,folder,digest):
    addr=ipaddress.ip_address(ip)
    need(addr.is_global and not addr.is_multicast and '%' not in ip,'one public address required')
    marker='    ssl_certificate /etc/letsencrypt/live/app.unda.pro/fullchain.pem;'
    need(old.count(marker)==1 and 'location = /api/webhooks/zernio' in old and 'api/billing/bog/callback' in old,'unexpected app host')
    maps=section('MAP','''geo $remote_addr $unda_launch_allowed {
    default 0;
    127.0.0.1 1;
    ::1 1;
    '''+str(addr)+''' 1;
}
map "$unda_launch_allowed:$request_method:$uri" $unda_launch_block {
    volatile;
    default 1;
    ~^1: 0;
    ~^0:POST:/(?:payment/(?:callback|subscription|chargeback)|api/billing/bog/callback|api/webhooks/zernio)$ 0;
    ~^0:(?:GET|HEAD):/__unda_launch_page[.]html$ 0;
}''')
    rules=section('RULE','''    if ($unda_launch_block) { return 418; }
    error_page 418 =503 /__unda_launch_page.html;
    location = /__unda_launch_page.html {
        internal;
        root '''+str(folder)+''';
        charset utf-8;
        default_type text/html;
        add_header Cache-Control "no-store, private" always;
        add_header Retry-After "3600" always;
        add_header X-Robots-Tag "noindex, nofollow" always;
        add_header X-Content-Type-Options nosniff always;
        add_header Referrer-Policy no-referrer always;
        add_header Strict-Transport-Security max-age=86400 always;
        add_header X-Frame-Options DENY always;
        add_header Content-Security-Policy "default-src 'none'; style-src 'sha256-'''+digest+''''; frame-ancestors 'none'; form-action 'none'; base-uri 'none'" always;
    }''')
    candidate=maps+old.replace(marker,rules+marker)
    need(clean(candidate)==old,'gate round-trip')
    return candidate
def render(backup,new):
    sites=backup/'sites'
    sites.mkdir()
    for host in r.SITE.parent.iterdir():
        dest=sites/host.name
        if host==r.SITE:dest.write_text(new)
        else:dest.symlink_to(host)
    n=r.NGINX.read_text()
    needle=str(r.SITE.parent)+'/*;'
    need(n.count(needle)==1,'nginx configuration')
    (backup/'nginx.conf').write_text(n.replace(needle,str(sites)+'/*;'))
    r.run('nginx','-t','-c',backup/'nginx.conf')
def probe(body,on):
    def request(path,*options):
        return r.run('curl','-q','--noproxy','*','--resolve','app.unda.pro:443:127.0.0.1',
            '--interface','127.0.0.2','-sS','--max-time','8','-w','%{http_code}',*options,r.ORIGIN+path)
    need(r.probe('/login')=='200','internal login')
    if not on:
        need(request('/login').endswith(b'200'),'public login')
        return
    for path in ('/','/login','/cabinet?tab=usage','/admin','/api/auth/get-session','/api/webhooks/zernio','/payment/callback','/assets/'):
        check=request(path,'-H','X-Forwarded-For: 127.0.0.1','-H','X-Real-IP: 127.0.0.1')
        need(check[-3:]==b'503' and check[:-3]==body,'gate '+path+' '+check[-3:].decode())
    need(request('/cabinet/brand?visual=generate','-d','{}').endswith(b'503'),'blocked POST')
    # The existing webhook handlers must reject unsigned data themselves.
    for url in ['/api/billing/bog/callback','/api/webhooks/zernio']:
        code=request(url,'-H','Content-Type: application/json','-d','{}')[-3:]
        need(code in (b'400',b'401',b'403',b'422'),'webhook '+url+' '+code.decode())
    out('GATE_OK 8 guest pages, header isolation, blocked writes, signed callback routes')
def run():
    commit=r.git('rev-parse','HEAD').decode().strip()
    for p in ('i','i.py','release-offers.py',page):
        need((here.parent/p).read_bytes()==r.blob(commit,p),'file mismatch '+p)
    mode=sys.argv[1] if len(sys.argv)>1 else 'test'
    need(mode in ('on','off','test','check'),'bash i on IP | test | off')
    old=r.SITE.read_text()
    need(not r.SITE.is_symlink() and r.SITE.stat().st_uid==0,'site')
    body=r.blob(commit,page)
    base=clean(old)
    if mode=='test':
        probe(body,old!=base)
        out('GATE_ACTIVE',old!=base)
        return
    if mode=='off':
        need(base!=old,'gate not installed')
        new=base
    else:
        need(len(sys.argv)==3,'one IP')
        addr=ipaddress.ip_address(sys.argv[2])
        source=r.run('nginx','-T').decode()
        need(not re.search(r'(?m)^\s*(?:set_real_ip_from|real_ip_header)\s',source),'check proxy settings')
        nic=r.run('ip','-o','addr','show').decode()
        need(all((' '+a[4][0]+'/') in nic for a in socket.getaddrinfo('app.unda.pro',443,type=socket.SOCK_STREAM)),'check DNS')
        styles=re.findall(b'<style>(.*?)</style>',body,re.S)
        need(len(styles)==1 and b'<script' not in body and b'2027-01-15' in body,'page')
        digest=base64.b64encode(hashlib.sha256(styles[0]).digest()).decode()
        folder=Path('/var/www')/('unda-launch-'+hashlib.sha256(body).hexdigest()[:14])
        new=gated(base,str(addr),folder,digest)
    b=Path(tempfile.mkdtemp(prefix='unda-ip.',dir=r.BACKUPS))
    out('GATE_BACKUP',b)
    (b/'before').write_text(old)
    (b/'after').write_text(new)
    render(b,new)
    if mode=='check':
        out('GATE_CONFIG_OK')
        return
    if mode=='on':
        if not folder.exists():
            folder.mkdir(mode=0o755)
            file=folder/'__unda_launch_page.html'
            file.write_bytes(body)
            file.chmod(0o644)
            folder.chmod(0o755)
        need(folder.resolve()==folder and folder.stat().st_uid==0 and (folder/'__unda_launch_page.html').read_bytes()==body,'launch directory')
    need(r.SITE.read_text()==old,'site drift')
    signal.pthread_sigmask(signal.SIG_BLOCK,[signal.SIGINT,signal.SIGHUP,signal.SIGTERM])
    try:
        r.install(new.encode(),r.SITE,r.SITE)
        r.run('nginx','-t')
        r.run('systemctl','reload','nginx')
        time.sleep(1)
        probe(body,mode=='on')
    except BaseException:
        r.install(old.encode(),r.SITE,r.SITE)
        r.run('nginx','-t')
        r.run('systemctl','reload','nginx')
        out('GATE_RESTORED')
        raise
    out('GATE_ACTIVE',mode=='on')
if __name__=='__main__':
    try:
        os.umask(0o077)
        resource.setrlimit(resource.RLIMIT_CORE,(0,0))
        os.environ['PATH']='/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
        need(os.geteuid()==0 and os.environ.get('SUDO_USER')=='ubuntu' and socket.gethostname().split('.')[0]=='unda-prod-01','server only')
        with open('/run/lock/unda-public.lock','a') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            run()
    except Exception as e:
        out('GATE_STOP',str(e)[:140] if type(e) is RuntimeError else type(e).__name__)
        sys.exit(1)
