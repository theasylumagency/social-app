"""Display only this trial's completed synthetic answers for a text-only console.
Usage: python3 console.py  (space for next page, q to exit, r to redraw).
"""
import os,sys,termios,tty,base64,json,hashlib,zlib,textwrap,lzma
from pathlib import Path
def records():
    fields=('requested','actual','variant','case','stage','text','elapsed_s','time','input_tokens','output_tokens','complete')
    folder=Path(__file__).resolve().parent/'answers'
    rows=[]
    for v in ['T0','T1','A','O']:
        for c in 'ABCD':
            for s in (1,2):
                obj=json.loads((folder/f'{v}-{c}-{s}.json').read_bytes())
                if not obj['complete'] or obj['variant']!=v or obj['stage']!=s or obj['case']!=c:raise ValueError('missing')
                rows.append({k:obj[k] for k in fields})
    return rows
def main():
    data=json.dumps(records(),ensure_ascii=False,separators=(',',':')).encode()
    b=base64.b64encode(lzma.compress(data)).decode()
    alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/='
    size=64*29
    total=(len(b)+size-1)//size
    n=0
    old=termios.tcgetattr(0)
    try:
        tty.setcbreak(0)
        while 0<=n<total:
            block=b[n*size:(n+1)*size]
            lines=['\033[H\033[2J'+alphabet,'PAGE %02d/%02d %-4d %08x'%(n+1,total,len(block),zlib.crc32(block))]
            lines.extend(block[i:i+64] for i in range(0,len(block),64))
            lines.append('space next / b back / q quit')
            print('\r\n'.join(lines),end='',flush=True)
            cmd=sys.stdin.read(1)
            if cmd=='q': break
            if cmd=='b': n=max(0,n-1)
            if cmd==' ': n+=1
    finally:
        termios.tcsetattr(0,termios.TCSADRAIN,old)
        print('\033[H\033[2JRESULTS',len(data),hashlib.sha256(data).hexdigest()[:16])
if __name__=='__main__':main()
