"""Read only two provider settings from existing service files. Never echo any value."""
import os,re,subprocess,runpy,sys
from pathlib import Path
if os.geteuid()==0:raise SystemExit('Run as the ordinary account')
for path in ('/etc/unda-social/openai.env','/etc/unda-social/anthropic.env','/etc/unda/anthropic.env'):
    if all(os.getenv(k) for k in ('OPENAI_API_KEY','ANTHROPIC_API_KEY')):break
    proc=subprocess.run(['sudo','-n','grep','-E','^(export )?(OPENAI_API_KEY|ANTHROPIC_API_KEY)=',path],
                          stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
    if proc.returncode:continue
    for row in proc.stdout.decode().splitlines():
        k,_,v=row.removeprefix('export ').partition('=')
        if k in ('OPENAI_API_KEY','ANTHROPIC_API_KEY') and v and not os.getenv(k):os.environ[k]=v.strip().strip('"').strip("'")
    del proc
runpy.run_path(str(Path(__file__).resolve().with_name('run.py')),run_name='__main__')
