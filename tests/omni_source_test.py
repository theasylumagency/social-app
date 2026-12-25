"""Offline tests for the single-photo read. No Postgres or Meta access."""
import contextlib
import importlib.util
import io
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location(
    'cups_source', Path(__file__).resolve().parents[1] / 'scripts/omni/cups_source.py')
source = importlib.util.module_from_spec(spec)
spec.loader.exec_module(source)

# Marker fixture: APP0, 1024 by 1280 baseline frame, scan, end marker.
JPEG = bytes.fromhex('ffd8 ffe0 0007 4a46494600 ffc0 0011 08 0500 0400 03 012200 021101 031101 '
                     'ffda 000c 03 0100 0211 0311 003f00 0f ffd9')
ROW = JPEG.hex().encode() + b'\n'


class Source(unittest.TestCase):
    def setUp(self):
        self.scope = self.enterContext(patch.object(source, '_check_scope', wraps=source._check_scope))
        self.enterContext(patch.object(source, 'sys')).flags.isolated = 1
        self.enterContext(patch.object(source.os, 'geteuid', return_value=0))
        self.enterContext(patch.object(source.os, 'getegid', return_value=0))
        self.enterContext(patch.dict(source.os.environ, {'SUDO_USER': 'ubuntu', 'SECRET': 'private'}))
        self.host = self.enterContext(patch.object(source.socket, 'gethostname', return_value='unda-prod-01'))
        self.run = self.enterContext(patch.object(source.subprocess, 'run'))
        self.run.return_value = subprocess.CompletedProcess([], 0, stdout=ROW)

    def test_exact_bytes_read_once_via_scoped_read_only_psql(self):
        self.assertEqual(source.load_photo(), JPEG)
        self.scope.assert_called_once()
        self.run.assert_called_once()
        args, opts = self.run.call_args
        self.assertEqual(args[0][:3], ['/usr/bin/sudo', '-nHu', 'unda'])
        self.assertIn('/usr/bin/psql', args[0])
        self.assertIn('-XqAtw', args[0])
        self.assertEqual(opts['stderr'], subprocess.DEVNULL)
        self.assertNotIn('SECRET', opts['env'])
        sql = opts['input'].decode()
        self.assertTrue(sql.strip().startswith('BEGIN READ ONLY;'))
        self.assertIn('52ca64c7-4b50-42bd-bfe5-b7bf9524c36f', sql)
        self.assertIn('1549294398259662', sql)
        for marker in ('p.content_hash = sha256(', 'ორი ერთნაირი ჭიქა', 'ლურჯი ზოლი', 'w.owner_user_id = s.owner_id',
                       "p.status = 'published'", 'NOT p.photo_story', 'p.cards IS NULL', "p.mime = 'image/jpeg'"):
            self.assertIn(marker, sql)
        self.assertNotRegex(sql, r'(?i)\b(insert|update|delete|ciphertext|token|truncate)\b')

    def test_wrong_server_never_connects(self):
        self.host.return_value = 'wrong-host'
        with self.assertRaises(RuntimeError):
            source.load_photo()
        self.run.assert_not_called()

    def test_bad_missing_multiple_or_unexpected_image_fails_closed(self):
        for bad in (b'', JPEG[:2] + JPEG[-2:], JPEG[:-1], JPEG.replace(b'\xff\xc0', b'\xff\xe1'),
                    JPEG.replace(b'\x05\x00\x04\x00', b'\x04\x00\x04\x00'),
                    JPEG.replace(b'\xff\xda\x00\x0c', b'\xff\xda\xff\xff')):
            self.run.return_value.stdout = bad.hex().encode() + b'\n'
            with self.assertRaises(RuntimeError):
                source.load_photo()
        for output in (ROW + ROW, b'not-hex', b'ff' * (source.MAX_BYTES + 1)):
            self.run.return_value.stdout = output
            with self.assertRaises(RuntimeError):
                source.load_photo()

    def test_errors_never_expose_output_or_command_details(self):
        self.run.side_effect = [subprocess.CompletedProcess([], 1, stdout=ROW),
                                subprocess.TimeoutExpired('private', 12), OSError('private')]
        captured = io.StringIO()
        with contextlib.redirect_stdout(captured), contextlib.redirect_stderr(captured):
            for _ in range(3):
                with self.assertRaisesRegex(RuntimeError, '^OMNI_SOURCE_UNAVAILABLE$'):
                    source.load_photo()
        self.assertEqual(captured.getvalue(), '')


if __name__ == '__main__':
    unittest.main()
