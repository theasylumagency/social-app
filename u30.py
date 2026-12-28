"""Public launch + FAQ only. No app, policy, asset or database writes.

bash u30 test | check | p | s | v | rollback
Rollback restores the exact two-page baseline before any u29 app rollback.
"""
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import sys
import tempfile

HERE = Path(__file__).resolve()
APP = "f464f99b59b470b1d7b4fb86d170ff2d285b7983"
TOOLS = {"u30", "u30.py", "u30-test.py"}
MARKETING = {"index.html", "social/index.html"}
ENTRY = "https://app.unda.pro/research"
BOTH = (
    ("შევისწავლით შენს ბიზნესსა და კონკურენტებს, შევადგენთ სოციალური მედიის სტრატეგიას და მოვამზადებთ ერთი პოსტის ტექსტს ვიზუალის იდეით. ნახავ, ვის უნდა ელაპარაკო და რატომ.",
     "შევისწავლით შენს ბრენდს. UNDA-ს სტრატეგიული დირექტორი გაჩვენებს, რა გავიგეთ შენს საქმიანობაზე, რომელ წყაროებს დავეყრდენით და რა დარჩა დასაზუსტებელი."),
    ("ვებსაიტი არ გაქვს? რეგისტრაციის შემდეგ შეგიძლია შენი საქმიანობა ორი-სამი წინადადებით აღწერო.",
     'ვებსაიტი არ გაქვს? <a class="quiet" href="' + ENTRY + '">დაიწყე ბიზნესის აღწერით ↗</a> რეგისტრაციის შემდეგ მოკლედ მოგვიყევი, რას აკეთებ და ვის ემსახურები.'),
    ("კვლევას ანგარიშში შესვლისა და ბრენდის დადასტურების შემდეგ დავიწყებთ. ბარათი არ გჭირდება.",
     "ანგარიშში შესვლის შემდეგ გადაამოწმე ბრენდის მონაცემები და დაიწყე უფასო კვლევა. ბარათი არ გჭირდება."),
)
SOCIAL = (
    ("ბრენდის შეფასება, კონკურენტებთან შედარება, სტრატეგია და ერთი პოსტის ტექსტი ვიზუალის იდეით. შედეგები შენს კაბინეტში რჩება.",
     "ბრენდის პირველადი შეფასება, წყაროები და კითხვები, რომლებზეც შენი პასუხი გვჭირდება. შედეგები შენს კაბინეტში რჩება."),
    ("რეგისტრაციისა და ანგარიშის დადასტურების შემდეგ უფასოდ შევისწავლით ერთ ბრენდს და შევადარებთ კონკურენტებს. მიიღებთ სტრატეგიას, ერთი პოსტის ტექსტსა და ვიზუალის იდეას. კვირის დაგეგმვა და ვიზუალური მასალის შექმნა ფასიან პაკეტში შედის. კვლევისთვის ბარათი არ გჭირდებათ.",
     "ანგარიშის დადასტურების შემდეგ ერთ ბრენდს ერთხელ უფასოდ შევისწავლით. სტრატეგიული დირექტორი გაგაცნობთ პირველად შეფასებას, წყაროებსა და დასაზუსტებელ საკითხებს. კვლევისთვის ბარათი არ გჭირდებათ. სტრატეგიის შემუშავება, კვირის დაგეგმვა და პოსტების მომზადება ფასიან პაკეტში შედის."),
    ("შეგიძლიათ საიტის მისამართით ან საქმიანობის მოკლე აღწერით დაიწყოთ. თუ ფოტოები და დოკუმენტებიც გაქვთ, ბრენდის მასალების ანალიტიკოსი მათაც შეისწავლის. დავაზუსტებთ, რა ვიცით თქვენი საქმიანობის შესახებ და რა გვჭირდება თქვენგან გადასამოწმებლად. სტრატეგიულ დირექტორთან ერთად განსაზღვრავთ მიზანს. სოციალური გვერდების დაკავშირება გამოქვეყნებისთვის დაგჭირდებათ.",
     "მიუთითეთ ვებსაიტი ან მოკლედ აღწერეთ, რას აკეთებთ და ვის ემსახურებით. ფასიან პაკეტში კვლევის შემდეგ Facebook-ის, Instagram-ისა და LinkedIn-ის სპეციალისტები თითოეულ ქსელს შეაფასებენ. თუ ანგარიში არ დაგიკავშირებიათ, სპეციალისტი გირჩევთ, რამდენად გამოგადგებათ ეს არხი და რატომ."),
    ("თითოეულს თავისი სპეციალისტი ჰყავს. ისინი დამოუკიდებლად არჩევენ თემასა და ფორმატს. ერთი რილსი შეიძლება Facebook-საც მოუხდეს და Instagram-საც. ასეთ შემთხვევაში მას ორივე არხზე თქვენი ნებართვით გამოვიყენებთ.",
     "სტრატეგიას მხოლოდ დაკავშირებული ანგარიშებისთვის ვადგენთ, ამიტომ თავიდან ერთი მაინც დააკავშირეთ. პოსტებს ვამზადებთ გეგმაში შეტანილი აქტიური არხებისთვის. გამოქვეყნებას თქვენი ცალკე ნებართვა სჭირდება."),
)


def need(ok, error):
    if not ok:
        raise RuntimeError(error)


def patch(name, raw):
    need(name in MARKETING, "page outside scope")
    text = raw.decode("utf-8")
    need(text.count('id="launch-go"') == 1 and text.count('id="launch-hint"') == 1
         and text.count('id="launch-site"') == 1, "launch controls " + name)
    edits = BOTH + (SOCIAL if name == "social/index.html" else ())
    for index, (old, new) in enumerate(edits):
        need(text.count(old) == 1 and new not in text, f"unexpected copy {name} #{index+1}")
        text = text.replace(old, new)
    need(all(old not in text and text.count(new) == 1 for old, new in edits), "copy check")
    need(all(s not in text for s in ("ვიზუალის იდეით", "ვიზუალის იდეას", "ერთ მზა პოსტს",
                                     "სოციალური გვერდების დაკავშირება გამოქვეყნებისთვის")), "old promise " + name)
    return text.encode("utf-8")


def prepare(u, prior, save):
    live = Path(prior["live"])
    work = Path(tempfile.mkdtemp(prefix=".ms.", dir=live.parent))
    stage = work / "site"
    try:
        u.r.run("cp", "-a", live, stage)
        before = prior["after"]
        need(u.p.s.files_of(stage) == before, "copy drift")
        for name in sorted(MARKETING):
            file = stage / name
            need(file.resolve() == file and file.is_file() and file.stat().st_nlink == 1
                 and not any(os.path.lexists(str(file) + ext) for ext in (".br", ".gz")), "unexpected page " + name)
            file.write_bytes(patch(name, file.read_bytes()))
        after = u.p.s.files_of(stage)
        need(before.keys() == after.keys() and {n for n in before if before[n] != after[n]} == MARKETING,
             "unexpected public diff")
        record = dict(live=str(live), stage=str(stage), before=before, after=after)
        need(u.p.s.files_of(live) == before, "public drift during staging")
        path = save / "public.tmp"
        path.write_text(json.dumps(record, sort_keys=True))
        path.replace(save / "public.json")
    except BaseException:
        shutil.rmtree(work, ignore_errors=True)
        raise


def verify(u, save, prior, active):
    record = u.ms.verify_public(save, active)
    need(record["live"] == prior["live"] and record["before"] == prior["after"], "u28 public checkpoint")
    need(record["before"].keys() == record["after"].keys() and
         {k for k in record["before"] if record["before"][k] != record["after"][k]} == MARKETING, "public scope")
    old, new = (Path(record[k]) for k in (("stage", "live") if active else ("live", "stage")))
    for name in MARKETING:
        need(patch(name, (old / name).read_bytes()) == (new / name).read_bytes(), "unreviewed output " + name)
    return record


def switch(u, save, prior, forward):
    record = verify(u, save, prior, not forward)
    blocked = signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGHUP, signal.SIGINT, signal.SIGTERM])
    try:
        u.p.s.exchange(record)
        try:
            verify(u, save, prior, forward)
        except BaseException:
            u.p.s.exchange(record)
            verify(u, save, prior, not forward)
            raise
    finally:
        signal.pthread_sigmask(signal.SIG_SETMASK, blocked)


def main(mode):
    need(mode in ("check", "p", "s", "v", "rollback"), "action")
    spec = importlib.util.spec_from_file_location("cabinet_release", HERE.with_name("u29.py"))
    u = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(u)
    r = u.r
    head = r.git("rev-parse", "--verify", "HEAD").decode().strip()
    r.git("merge-base", "--is-ancestor", APP, head)
    diff = set(r.git("diff", "--no-renames", "--name-only", "-z", APP, head).decode().split("\0")) - {""}
    need(diff == TOOLS, "unexpected public release manifest")
    for name in TOOLS:
        file = HERE.with_name(name)
        need(file.resolve() == file and file.is_file() and file.read_bytes() == r.blob(head, name), "tool drift " + name)
    u.manifest(APP)
    target = r.ROOT / APP[:12]
    need(r.working(r.WEB) == target, "u29 is not active")
    baseline = r.BACKUPS / ("unda-u28-" + u.OLD.name)
    u.weekly.protected(baseline)
    need((baseline / "commit").read_text() == u.BASE, "u28 checkpoint")
    prior = json.loads((baseline / "public.json").read_text())
    save = r.BACKUPS / ("unda-u30-" + head[:12])
    if not os.path.lexists(save / "public.json"):
        u.ms.verify_public(baseline, True)
        if mode == "check":
            for name in MARKETING:
                patch(name, (Path(prior["live"]) / name).read_bytes())
            print("U30 PREFLIGHT_OK")
            return
        need(mode in ("p", "s"), "no public checkpoint")
        save.mkdir(mode=0o700, exist_ok=True)
        u.weekly.protected(save)
        prepare(u, prior, save)
    u.weekly.protected(save)
    active = u.p.s.files_of(u.p.s.public_root()) != prior["after"]
    verify(u, save, prior, active)
    if mode == "rollback":
        need(active, "already on the original site")
        switch(u, save, prior, False)
        u.ms.verify_public(baseline, True)
        print("U30 PUBLIC_RESTORED")
        return
    # Verify u29 via its original checks with the new separate public record.
    u.ms.settings()
    u.u28.baseline_database()
    u.r.validate(u.OLD)
    u.ms.operator_check(target)
    u.baseline_sources()
    u.u28.check_stage(r.BACKUPS / ("unda-u29-" + target.name), APP, target, True)
    u.uv.media_tools()
    u.ms.x.probes(True)
    if not active and mode == "s":
        switch(u, save, prior, True)
        active = True
    need(mode != "v" or active, "public update is not live")
    print("U30", "APP_AND_PUBLIC_VERIFIED" if active else "PREPARED", head[:12])


if __name__ == "__main__":
    try:
        os.umask(0o077)
        os.environ["PATH"] = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
        need(len(sys.argv) <= 2 and os.geteuid() == 0 and os.environ.get("SUDO_USER") == "ubuntu"
             and socket.gethostname().split(".")[0] == "unda-prod-01", "server only")
        with open("/run/lock/unda-public.lock", "a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            main(sys.argv[1] if len(sys.argv) > 1 else "check")
    except Exception as exc:
        print("U30 STOP", str(exc)[:160] if type(exc) is RuntimeError else type(exc).__name__)
        sys.exit(1)
