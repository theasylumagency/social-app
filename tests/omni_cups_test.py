"""Local fixtures only. No API, DB, user key, or deployment required."""
import base64
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import socket
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('cups', Path(__file__).resolve().parents[1] / 'scripts/omni/cups.py')
cups = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cups)
SECRET = 'not-a-live-key'
IMAGE = b'placeholder source bytes'
VIDEO = b'\x00\x00\x00\x18ftyp' + b'fake-video' * 15
DOC = {'status':'completed', 'usage':{'total_tokens': 58150,'total_input_tokens':220,'total_output_tokens':57920,'total_thought_tokens':10},
       'steps':[{'type':'user_input','content':[]},{'type':'model_output','content':[
           {'type':'video','mime_type':'video/mp4','data':base64.b64encode(VIDEO).decode()}]}]}


class CupsTest(unittest.TestCase):
    def setUp(self):
        self.folder=Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(cups, 'ROOT', self.folder))
        self.enterContext(patch.object(cups, 'directory', return_value=os.getgid()))
        self.enterContext(patch.object(cups.access,'check_host'))
        self.enterContext(patch.object(cups, 'credentials', return_value=SECRET))
        self.photo=self.enterContext(patch.object(cups, 'load_photo', return_value=IMAGE))
        self.verify=self.enterContext(patch.object(cups.access,'verify', return_value=True))
        self.client=self.enterContext(patch.object(cups.access,'DirectHTTPS'))
        self.conn=self.client.return_value
        self.response=self.conn.getresponse.return_value
        self.response.status=200
        self.response.read.return_value=json.dumps(DOC).encode()
        self.logs=io.StringIO()
        self.enterContext(contextlib.redirect_stdout(self.logs))

    def tearDown(self):
        self.assertNotIn(SECRET,self.logs.getvalue())

    def test_status_and_validation_are_free(self):
        self.assertEqual(cups.run('status'),2)
        self.photo.assert_not_called()
        self.assertEqual(cups.run('check'),0)
        self.verify.assert_called_once_with(SECRET,False)
        self.photo.side_effect=RuntimeError('OMNI_SOURCE_UNAVAILABLE')
        with self.assertRaises(RuntimeError):
            cups.run('once')
        self.client.assert_not_called()
        self.assertEqual(list(self.folder.iterdir()),[])

    def test_one_submission_only(self):
        self.assertEqual(cups.run('once'),0)
        self.assertEqual(cups.run('once'),0)
        self.assertEqual(cups.run('status'),0)
        self.photo.assert_called_once()
        self.conn.request.assert_called_once()
        self.assertEqual(self.client.call_args.args[0],socket.AF_INET)
        args,kwargs=self.conn.request.call_args
        self.assertEqual(args,('POST','/v1beta/interactions'))
        self.assertEqual(kwargs['headers']['x-goog-api-key'],SECRET)
        obj=json.loads(kwargs['body'])
        self.assertEqual(obj['model'],'gemini-omni-1.2-flash')
        self.assertEqual(obj['response_format'],{'type':'video','duration':'10s','resolution':'720p','aspect_ratio':'9:16'})
        self.assertEqual([obj[k] for k in ('store','background','stream')],[False]*3)
        self.assertEqual(len(obj['input']),2)
        self.assertEqual(base64.b64decode(obj['input'][0]['data']),IMAGE)
        self.assertEqual(obj['input'][1]['text'].count('„'+cups.SPEECH+'“'),1)
        self.assertIn('მუსიკის გარეშე',obj['input'][1]['text'])
        self.assertIn(cups.SPEECH, (Path(cups.__file__).parent/'preview.mts').read_text())
        saved=self.folder/cups.MOVIE
        self.assertEqual(saved.read_bytes(),VIDEO)
        self.assertEqual(saved.stat().st_mode & 0o777,0o640)
        self.assertEqual((self.folder/'response.json').stat().st_mode & 0o777,0o600)
        self.assertIn('0.69546', self.logs.getvalue())

    def test_rejection_not_retried_or_reflected(self):
        self.response.status=400
        self.response.read.return_value=json.dumps({'error':{'message':SECRET,'status':'FAILED_PRECONDITION'}}).encode()
        self.assertEqual(cups.run('once'),1)
        self.assertEqual(cups.run('once'),1)
        self.conn.request.assert_called_once()
        self.assertIn('FAILED_PRECONDITION',self.logs.getvalue())
        self.assertNotIn(SECRET,(self.folder/'failure.json').read_text())
        self.assertFalse((self.folder/cups.MOVIE).exists())

    def test_ambiguous_timeout_blocks_further_generation(self):
        self.conn.getresponse.side_effect=TimeoutError(SECRET)
        with self.assertRaises(TimeoutError):
            cups.run('once')
        self.assertEqual(cups.run('once'),2)
        self.assertIn('no_retry',self.logs.getvalue())
        self.conn.request.assert_called_once()

    def test_preflight_failure_is_safe_to_resume(self):
        self.conn.connect.side_effect=TimeoutError(SECRET)
        with self.assertRaises(TimeoutError):
            cups.run('once')
        self.assertFalse((self.folder/'submitted').exists())
        self.conn.request.assert_not_called()

    def test_unrecognized_response_retained_and_never_retried(self):
        self.response.read.return_value=b'{"status":"completed","steps":[]}'
        for _ in range(2):
            with self.assertRaises(RuntimeError):
                cups.run('once')
        self.conn.request.assert_called_once()
        self.assertTrue((self.folder/'response.json').exists())
        self.assertFalse((self.folder/cups.MOVIE).exists())

    def test_parallel_run_does_not_post(self):
        fd=os.open(self.folder, os.O_DIRECTORY|os.O_RDONLY)
        try:
            cups.fcntl.flock(fd, cups.fcntl.LOCK_EX)
            self.assertEqual(cups.run('once'),2)
        finally:
            os.close(fd)
        self.client.assert_not_called()


if __name__=='__main__':
    unittest.main()
