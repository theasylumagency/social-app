"""python3 -I -B tests/omni_access_test.py. Temporary paths, mocked console and HTTPS."""
from contextlib import redirect_stderr, redirect_stdout
import importlib.util
import io
import json
import os
from pathlib import Path
import socket
import ssl
import stat
import tempfile
import unittest
from unittest.mock import call, patch, MagicMock
import warnings

spec = importlib.util.spec_from_file_location('access', Path(__file__).resolve().parents[1] / 'scripts/omni/access.py')
access = importlib.util.module_from_spec(spec)
spec.loader.exec_module(access)
RealDirectHTTPS = access.DirectHTTPS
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
        self.https = self.enterContext(patch.object(access, 'DirectHTTPS'))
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
        self.https.assert_called_once_with(socket.AF_INET, unittest.mock.ANY)
        self.conn.request.assert_called_once_with('GET', '/v1beta/models', headers={'X-Goog-Api-Key': KEY})
        self.conn.close.assert_called_once()
        self.assertEqual(self.dest.read_bytes(), f'GEMINI_API_KEY={KEY}\n'.encode())
        before = self.dest.stat()
        self.assertEqual(stat.S_IMODE(before.st_mode), 0o600)
        self.assertEqual(before.st_nlink, 1)
        self.invoke('set', 1)
        self.invoke('check')
        self.assertEqual(self.https.call_count, 1)
        result = self.invoke('verify')
        self.assertIn('OMNI_PATH IPv4', result)
        self.assertIn('OMNI_AUTH verified', result)
        self.assertIn('OMNI_MODEL visible', result)
        self.https.assert_called_with(socket.AF_INET, unittest.mock.ANY)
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
        for status in (302, 400, 401, 402, 403, 429, 503):
            self.https.reset_mock()
            self.reply.status = status
            self.invoke('set', 1)
            self.assertEqual(self.https.call_count, 3 if status == 401 else 1)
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
                self.assertIn('OMNI_DETAIL UNRECOGNIZED_REASON', output)
            self.assertFalse(self.dest.exists())

    def test_400_classifies_messages_without_error_info_and_never_echoes_credentials(self):
        self.reply.status = 400
        cases = [
            ('User location is not supported for the API use.', 'LOCATION_UNSUPPORTED'),
            ('Free tier is not available in your country. Please enable billing.', 'FREE_TIER_LOCATION'),
            ('API not supported in this region without billing.', 'LOCATION_AND_BILLING'),
            ('Prepay required for project.', 'PREPAY_REQUIRED'),
            ('Billing account is disabled.', 'BILLING_DISABLED'),
            ('You must enable billing.', 'BILLING_REQUIRED'),
            ('Gemini API has not been used in project.', 'SERVICE_DISABLED'),
            ('Please use an authorization key.', 'AUTH_KEY_REQUIRED'),
            ('Standard API keys are no longer accepted.', 'API_KEY_UNSUPPORTED'),
            ('Your API key was reported as leaked.', 'API_KEY_LEAKED'),
            ('API key expired. Please renew the API key.', 'API_KEY_EXPIRED'),
            ('API key not valid. Please pass a valid API key.', 'API_KEY_INVALID'),
            ('Request contains an invalid argument.', 'MALFORMED_REQUEST'),
        ]
        for key in (KEY, 'AIza' + 'x' * 35):
            self.ask.return_value = key
            for message, expected in cases:
                with self.subTest(expected=expected):
                    self.reply.read.return_value = json.dumps({'error': {
                        'status': 'FAILED_PRECONDITION', 'message': f'{message} {key}',
                    }}).encode()
                    output = self.invoke('set', 1)
                    self.assertIn('OMNI_METADATA_HTTP 400', output)
                    self.assertIn('OMNI_RPC_STATUS FAILED_PRECONDITION', output)
                    self.assertIn('OMNI_DETAIL MESSAGE_MATCH', output)
                    self.assertIn('OMNI_REASON ' + expected, output)
                    denied = expected.startswith(('AUTH_KEY_', 'API_KEY_'))
                    self.assertIn('OMNI_AUTH ' + ('denied' if denied else 'unconfirmed'), output)
                    self.assertNotIn(key, output)
                    self.assertFalse(self.dest.exists())
        self.sleep.assert_not_called()

    def test_structured_reason_precedes_message_and_ignores_junk_details(self):
        self.reply.status = 400
        self.reply.read.return_value = json.dumps({'error': {
            'status': 'INVALID_ARGUMENT', 'message': 'Invalid API key: ' + KEY,
            'details': [None, 123, {'reason': []}, {'reason': KEY}, {'reason': 'API_KEY_EXPIRED'}],
        }}).encode()
        output = self.invoke('set', 1)
        self.assertIn('OMNI_RPC_STATUS INVALID_ARGUMENT', output)
        self.assertIn('OMNI_DETAIL ERROR_INFO', output)
        self.assertIn('OMNI_REASON API_KEY_EXPIRED', output)
        self.assertNotIn('API_KEY_INVALID', output)
        self.assertFalse(self.dest.exists())

    def test_error_code_in_place_of_status_and_payment_required(self):
        for status, code in [(400, 'failed_precondition'), (402, 'payment_required')]:
            self.reply.status = status
            self.reply.read.return_value = json.dumps({'error': {
                'code': code, 'message': 'Prepay billing is required. ' + KEY,
            }}).encode()
            output = self.invoke('set', 1)
            self.assertIn('OMNI_RPC_STATUS ' + code.upper(), output)
            self.assertIn('OMNI_REASON PREPAY_REQUIRED', output)
            self.assertIn('OMNI_AUTH unconfirmed', output)
            self.assertFalse(self.dest.exists())
        self.sleep.assert_not_called()

    def test_unknown_400_does_not_blame_the_key_or_print_raw_fields(self):
        self.reply.status = 400
        for body, detail in [
            (KEY.encode(), 'UNREADABLE_ERROR_BODY'),
            (b'[]', 'NO_ERROR_OBJECT'),
            (json.dumps({'error': {'status': KEY, 'message': KEY}}).encode(), 'NO_REASON'),
            (json.dumps({'error': {'status': [], 'message': [KEY],
                                   'details': [{'reason': KEY}]}}).encode(), 'UNRECOGNIZED_REASON'),
        ]:
            self.reply.read.return_value = body
            output = self.invoke('set', 1)
            self.assertIn('OMNI_DETAIL ' + detail, output)
            self.assertIn('OMNI_AUTH unconfirmed', output)
            self.assertNotIn('OMNI_REASON', output)
            self.assertNotIn('OMNI_RPC_STATUS', output)
            self.reply.read.assert_called_with(16_384)
            self.assertFalse(self.dest.exists())

    def test_paths_use_one_prompt_and_save_only_after_matching_list_response(self):
        for working in (socket.AF_INET, socket.AF_INET6):
            with self.subTest(working=working), patch.object(access, 'metadata') as send:
                self.ask.reset_mock()
                def reply(key, name, family):
                    self.assertEqual(key, KEY)
                    self.assertEqual(name, 'models')
                    if family == working:
                        return 200, VISIBLE
                    return 400, {'reason': 'LOCATION_UNSUPPORTED'}
                send.side_effect = reply
                label = 'IPv4' if working == socket.AF_INET else 'IPv6'
                output = self.invoke('paths')
                self.assertIn('OMNI_VERIFIED_PATHS ' + label + '\n', output)
                self.assertIn('OMNI_MODEL visible', output)
                self.assertIn('OMNI_REASON LOCATION_UNSUPPORTED', output)
                self.assertEqual(send.call_args_list, [call(KEY, 'models', family) for family, _ in access.PATHS])
                self.assertEqual(self.dest.stat().st_mode & 0o777, 0o600)
                before = self.dest.stat()
                self.invoke('paths')
                self.assertEqual(self.dest.stat(), before)
                self.ask.assert_called_once()
                self.dest.unlink()
        self.sleep.assert_not_called()

    def test_stored_verify_stays_on_ipv4_for_model_lookup_and_network_failure(self):
        self.dest.write_text('GEMINI_API_KEY=' + KEY + '\n')
        self.dest.chmod(0o600)
        before = self.dest.stat()
        self.reply.read.side_effect = [b'{"models":[{"name":"models/other"}]}',
                                       json.dumps({'name': access.MODEL}).encode()]
        self.assertIn('OMNI_MODEL visible', self.invoke('verify'))
        self.conn.request.side_effect = TimeoutError(KEY)
        self.assertIn('OMNI_STOPPED', self.invoke('verify', 1))
        self.assertEqual(self.https.call_args_list, [call(socket.AF_INET, unittest.mock.ANY)] * 3)
        self.ask.assert_not_called()
        self.sleep.assert_not_called()
        self.assertEqual(self.dest.stat(), before)

    def test_paths_no_write_on_two_failures_or_missing_network(self):
        for issue in (TimeoutError(KEY), socket.gaierror(KEY), ssl.SSLError(KEY),
                      OSError(KEY), ValueError(KEY), (400, {'reason': 'LOCATION_UNSUPPORTED'})):
            with patch.object(access, 'metadata', side_effect=[(400, {'reason': 'LOCATION_UNSUPPORTED'}), issue]):
                output = self.invoke('paths', 1)
                self.assertIn('OMNI_VERIFIED_PATHS none', output)
                self.assertFalse(self.dest.exists())
        self.sleep.assert_not_called()

    def test_native_families_keep_google_certificate_and_sni_and_restrict_methods(self):
        host = 'generativelanguage.googleapis.com'
        for family, addr in [(socket.AF_INET, ('192.0.2.5', 443)),
                             (socket.AF_INET6, ('2001:db8::a', 443, 0, 0))]:
            context = MagicMock()
            client = RealDirectHTTPS(family, context)
            record = (family, socket.SOCK_STREAM, socket.IPPROTO_TCP, '', addr)
            with patch.object(socket, 'getaddrinfo', return_value=[record]) as resolve, patch.object(socket, 'socket') as sock:
                client.connect()
                resolve.assert_called_once_with(host, 443, family, socket.SOCK_STREAM, socket.IPPROTO_TCP)
                sock.return_value.connect.assert_called_once_with(addr)
                context.wrap_socket.assert_called_once_with(sock.return_value, server_hostname=host)
            with patch.object(access, 'DirectHTTPS') as connection:
                connection.return_value.getresponse.return_value = self.reply
                self.assertEqual(access.metadata(KEY, 'models', family), (200, VISIBLE))
                tls = connection.call_args.args[1]
                self.assertTrue(tls.check_hostname)
                self.assertEqual(tls.verify_mode, ssl.CERT_REQUIRED)
                connection.return_value.request.assert_called_once_with('GET', '/v1beta/models',
                                                                         headers={'X-Goog-Api-Key': KEY})
                with self.assertRaises(RuntimeError):
                    access.metadata(KEY, 'interactions', family)

    def test_path_specific_model_check_uses_same_network(self):
        with patch.object(access, 'metadata', side_effect=[
            (200, {'models': [{'name': 'models/other'}]}), (200, {'name': access.MODEL}),
            OSError(KEY),
        ]) as send:
            output = self.invoke('paths')
            self.assertIn('OMNI_MODEL visible', output)
            self.assertIn('OMNI_NETWORK connection_failed', output)
            self.assertEqual(send.call_args_list, [call(KEY, 'models', socket.AF_INET),
                                                    call(KEY, access.MODEL, socket.AF_INET),
                                                    call(KEY, 'models', socket.AF_INET6)])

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
