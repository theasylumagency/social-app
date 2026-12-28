"""Offline rehearsal with synthetic marketing and policy pages, no service access."""
from pathlib import Path
from types import SimpleNamespace as Object
from tempfile import TemporaryDirectory
import hashlib
import importlib.util
import json
import os
import shutil
import unittest

here = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("public_copy", here / "u30.py")
site = importlib.util.module_from_spec(spec)
spec.loader.exec_module(site)


def fixture(name):
    original = site.BOTH + (site.SOCIAL if name == "social/index.html" else ())
    form = '<input id="launch-site"><p id="launch-hint"></p><a id="launch-go" href="https://app.unda.pro/research"></a>\r\n'
    return (form + "\n".join("<p>" + a + "</p>" for a, b in original)).encode()


def files_of(path):
    return {str(f.relative_to(path)): hashlib.sha256(f.read_bytes()).hexdigest()
            for f in path.rglob("*") if f.is_file()}


class PublicCopy(unittest.TestCase):
    def test_text(self):
        for page in site.MARKETING:
            old = fixture(page)
            result = site.patch(page, old)
            self.assertTrue(result.startswith(old.split(b"\r\n")[0] + b"\r\n"))
            self.assertEqual(result.count(b'href="https://app.unda.pro/research"'), 2)
            self.assertNotIn("ვიზუალის იდე".encode(), result)
            self.assertIn("სტრატეგიული დირექტორი".encode(), result)
            self.assertRaises(RuntimeError, site.patch, page, old + site.BOTH[0][0].encode())
            self.assertRaises(RuntimeError, site.patch, page, old.replace(site.BOTH[1][0].encode(), b""))
            self.assertRaises(RuntimeError, site.patch, page, result)
        self.assertRaises(RuntimeError, site.patch, "terms/index.html", fixture("index.html"))

    def test_exchange_and_recovery(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            live, save = root / "live", root / "save"
            save.mkdir()
            for name in site.MARKETING | {"terms/index.html", "privacy/index.html", "assets/main.js"}:
                path = live / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(fixture(name) if name in site.MARKETING else b"fixed")
            prior = dict(live=str(live), after=files_of(live))
            def exchange(record):
                a,b = Path(record["live"]),Path(record["stage"])
                os.rename(a,root/"swap")
                os.rename(b,a)
                os.rename(root/"swap",b)
            def verify(save,active):
                record = json.loads((save/"public.json").read_text())
                self.assertEqual(files_of(live),record["after" if active else "before"])
                self.assertEqual(files_of(Path(record["stage"])),record["before" if active else "after"])
                if active and fail:
                    raise RuntimeError("probe")
                return record
            tools = Object(r=Object(run=lambda cmd, flag, src, dest: shutil.copytree(src,dest)),
                           p=Object(s=Object(files_of=files_of,exchange=exchange)), ms=Object(verify_public=verify))
            site.prepare(tools,prior,save)
            self.assertEqual(files_of(live),prior["after"])
            fail = True
            self.assertRaisesRegex(RuntimeError,"probe",site.switch,tools,save,prior,True)
            self.assertEqual(files_of(live),prior["after"])
            fail = False
            site.switch(tools,save,prior,True)
            self.assertEqual({name for name,h in files_of(live).items() if prior["after"][name] != h},site.MARKETING)
            site.switch(tools,save,prior,False)
            self.assertEqual(files_of(live),prior["after"])


if __name__ == "__main__":
    unittest.main()
