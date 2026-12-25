"""python3 -I -B tests/omni_access_test.py. Temporary paths, mocked console and HTTPS."""
from contextlib import redirect_stderr, redirect_stdout
import importlib.util
import io
import json
import os
from pathlib import Path
import stat
import tempfile
import unittest
from unittest.mock import call, patch
import warnings

spec = importlib.util.spec_from_file_location('access', Path(__file__).resolve().parents[1] / 'scripts/omni/access.py')
access = importlib.util.module_from_spec(spec)
spec.loader.exec_module(access)
KEY = 'AQ.' + 'test-only_' * 6
VISIBLE = {'models': [{'name': access.MODEL}]}


class Access(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        self.dest = Path(folder) / 'omni.env'
        self.enterContext(patch.object(access, 'DEST', self.dest))
        self.enterContext(patch.object(access, 'OWNER', (os.getuid(), os.getgid())))
        self.host = self.enterContext(patch.object(access, 'check_host'))
        self.sleep = self.enterContext(patch.object(access.time, 'sleep'))
        self.ask = self.enterContext(patch.object(access.getpass, 'getpass', return_value=KEY))
        self.enterContext(patch.object(access.sys.stdin, 'isatty', return_value=True))
        self.https = self.enterContext(patch.object(access, 'HTTPSConnection'))
        self.conn = self.https.return_value
        self.reply = self.conn.getresponse.return_value
        self.reply.status = 200
        self.reply.read.return_value = json.dumps(VISIBLE).encode()

    def invoke(self, mode, code=0):
        output = io.StringIO()
        with redirect_stdout(output), redirect_stderr(output), patch.object(output, 'isatty', return_value=True):
            self.assertEqual(access.run(mode), code)
        self.assertNotIn(KEY, output.getvalue())
        return output.getvalue()

    def test_check_and_missing_verify_are_local(self):
        self.assertIn('absent', self.invoke('check'))
        self.invoke('verify', 1)
        self.host.side_effect = RuntimeError(KEY)
        self.invoke('set', 1)
        self.ask.assert_not_called()
        self.https.assert_not_called()
        self.assertFalse(self.dest.exists())

    def test_set_once_verify_unchanged(self):
        self.assertIn('OMNI_MODEL visible', self.invoke('set'))
        self.https.assert_called_once_with('generativelanguage.googleapis.com', context=unittest.mock.ANY, timeout=8)
        self.conn.request.assert_called_once_with('GET', '/v1beta/models', headers={'X-Goog-Api-Key': KEY})
        self.conn.close.assert_called_once()
        self.assertEqual(self.dest.read_bytes(), f'GEMINI_API_KEY={KEY}\n'.encode())
        before = self.dest.stat()
        self.assertEqual(stat.S_IMODE(before.st_mode), 0o600)
        self.assertEqual(before.st_nlink, 1)
        self.invoke('set', 1)
        self.invoke('check')
        self.assertEqual(self.https.call_count, 1)
        self.assertIn('verified', self.invoke('verify'))
        self.assertEqual(self.https.call_count, 2)
        self.ask.assert_called_once()
        self.assertEqual(before, self.dest.stat())

    def test_valid_list_allows_storage_when_omni_unconfirmed(self):
        self.ask.return_value = 'AIza' + 'x' * 35
        self.reply.read.return_value = b'{"models":[{"name":"models/other"}]}'
        self.conn.getresponse.side_effect = [self.reply, TimeoutError(KEY)]
        output = self.invoke('set')
        self.assertIn('OMNI_AUTH verified', output)
        self.assertIn('OMNI_MODEL unconfirmed', output)
        self.conn.request.assert_called_with('GET', '/v1beta/' + access.MODEL,
                                             headers={'X-Goog-Api-Key': self.ask.return_value})
        self.assertTrue(self.dest.exists())

    def test_no_redirect_or_storage_on_failure(self):
        for status in (302, 400, 403, 429, 503):
            self.https.reset_mock()
            self.reply.status = status
            self.invoke('set', 1)
            self.assertEqual(self.https.call_count, 3 if status == 403 else 1)
            if status in (302, 503):
                self.reply.read.assert_not_called()
        self.sleep.assert_has_calls([call(15), call(45)])
        self.reply.status = 200
        for body in [KEY.encode(), b'{}', b'{"models":[]}', b'{"models":[{"name":"bad"}]}']:
            self.reply.read.return_value = body
            self.invoke('set', 1)
        self.conn.request.side_effect = TimeoutError(KEY)
        self.invoke('set', 1)
        self.assertFalse(self.dest.exists())

    def test_only_fixed_error_reasons_are_visible(self):
        self.reply.status = 403
        for reason in ('BILLING_DISABLED', KEY):
            self.reply.read.return_value = json.dumps({
                'error': {'message': KEY, 'details': [{'reason': reason}]}
            }).encode()
            output = self.invoke('set', 1)
            if reason == 'BILLING_DISABLED':
                self.assertIn('OMNI_REASON BILLING_DISABLED', output)
                self.sleep.assert_not_called()
            else:
                self.assertNotIn('OMNI_REASON', output)
            self.assertFalse(self.dest.exists())

    def test_no_echo_fallback_or_malformed_keys(self):
        for value in ('', KEY + '\nX=1', KEY + ' ', KEY + '$', KEY + ';', 'wrong' * 12):
            self.ask.return_value = value
            self.invoke('set', 1)
        self.ask.side_effect = lambda _: warnings.warn(KEY, access.getpass.GetPassWarning)
        self.invoke('set', 1)
        self.https.assert_not_called()
        self.assertFalse(self.dest.exists())

    def test_private_paths_and_no_clobber(self):
        self.dest.parent.chmod(0o755)
        self.invoke('set', 1)
        self.dest.parent.chmod(0o700)
        self.dest.symlink_to('nonexistent')
        self.invoke('set', 1)
        self.dest.unlink()
        self.dest.write_text(f'GEMINI_API_KEY={KEY}\n')
        self.dest.chmod(0o640)
        self.invoke('verify', 1)
        self.dest.unlink()
        self.ask.assert_not_called()
        self.https.assert_not_called()
        self.conn.request.side_effect = lambda *a, **kw: self.dest.write_text('existing')
        self.invoke('set', 1)
        self.assertEqual(self.dest.read_text(), 'existing')


if __name__ == '__main__':
    unittest.main()
