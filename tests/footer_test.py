"""Run with python3 tests/footer_test.py <unedited static site directory>."""
import shutil
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

script = Path(__file__).resolve().parents[1] / 'footer.sh'
original = Path(sys.argv[1]).resolve()
pages = ['index.html', 'social/index.html', 'privacy/index.html', 'terms/index.html', 'refunds/index.html']
expected = '<span>© 2026 <a href="/terms">The Asylum Agency LLC</a></span>'.encode()
old = '<span>© 2026 <a href="/terms">შპს სააგენტო ასილუმი</a></span>'.encode()


def stage(source, target, success):
    run = subprocess.run(['bash', str(script), '--stage', str(source), str(target)],
                         capture_output=True, timeout=20)
    assert (run.returncode == 0) == success, run.stderr


with TemporaryDirectory() as tmp:
    root = Path(tmp)
    source = root / 'input'
    shutil.copytree(original, source)
    output = root / 'output'
    stage(source, output, True)
    for p in pages:
        before, after = ((d / p).read_bytes() for d in (source, output))
        assert (original / p).read_bytes() == before
        assert after.count(expected) == 1 and after.replace(expected, old) == before
        assert b'<div class="baseline">' + expected + b'<a href="#top">' in after
        print('OK', p)
    stage(source, output, False)
    stage(output, root / 'double', False)
    for i, name in enumerate(['index.html.br', 'social/index.html.gz', 'extra.html', 'refunds/index.html']):
        file = source / name
        file.write_text('changed')
        stage(source, root / str(i), False)
        file.unlink()
    stage(source, root / 'missing', False)
    print('OK 7 guard checks')
