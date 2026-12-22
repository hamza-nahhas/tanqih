"""Review packages: export, import on another computer, and bringing the decisions back."""
import copy
import json
import os
import shutil
import sys
import tempfile
import unittest
import wave
import zipfile
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

TMP = tempfile.mkdtemp(prefix="tanqih-test-")
os.environ["APPDATA"] = TMP                 # keep the real settings untouched
os.environ["XDG_CONFIG_HOME"] = TMP
os.environ["HOME"] = TMP

from tanqih import config, items, server, share, transcribe, worker  # noqa: E402

NAME = "درس 01.wav"


def tone(path, seconds=20, freq=220):
    t = np.arange(int(seconds * 16000)) / 16000
    x = (np.sin(2 * np.pi * freq * t) * 9000).astype(np.int16)
    x[5 * 16000:11 * 16000] = 0
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1), w.setsampwidth(2), w.setframerate(16000)
        w.writeframes(x.tobytes())


class Share(unittest.TestCase):
    """`a` is the coordinator's folder and `b` the reviewer's."""

    def setUp(self):
        self.root = Path(tempfile.mkdtemp(dir=TMP)).resolve()
        config.save_json(config.config_dir() / "library.json", {"folders": []})
        config.save_settings({"suggest_silence": 0, "suggest_loud": False, "detect_events": False, "output_dir": ""})
        self.a, self.b = self.root / "a", self.root / "b"
        self.a.mkdir(), self.b.mkdir()
        self.rec = self.a / NAME
        tone(self.rec)
        st = items.load_state(self.rec)
        st["list"]["text"] = "0:00:02 - 0:00:03 مزح\n0:00:13 - 0:00:14 كلام جانبي\n0:00:16 - 0:00:17 عطسة"
        items.save_state(self.rec, st)
        worker.prepare(self.rec, transcribe=False)
        config.save_json(transcribe.transcript_path(self.rec), {
            "windows": [[0, 20]], "words": [{"w": "كلمة", "s": 1.0, "e": 1.4, "p": 0.9}], "segments": []})

    def send(self, media, name, **kw):
        return share.export([media], name=name, **kw)

    def receive(self, pkg, folder, **kw):
        """Import as if only `folder` were on this computer."""
        config.save_json(config.config_dir() / "library.json", {"folders": [str(folder)]})
        moved = self.root / f"mail-{folder.name}"
        moved.mkdir(exist_ok=True)
        return share.import_package(shutil.copy(pkg, moved), dest=folder, **kw)["files"][0]

    def edit(self, media, n, **change):
        st = items.load_state(media)
        st["items"][n].update(change)
        items.save_state(media, st)

    def item(self, media, n):
        return items.load_state(media)["items"][n]

    def test_with_audio(self):
        r = self.receive(self.send(self.rec, "x"), self.b)
        got = self.b / NAME
        self.assertEqual((r["file"], r["new"], r["fresh"]), (str(got), 3, True))
        self.assertEqual(got.read_bytes(), self.rec.read_bytes())
        self.assertEqual(transcribe.load_transcript(got), transcribe.load_transcript(self.rec))
        self.assertEqual(items.load_state(got)["items"], items.load_state(self.rec)["items"])
        self.assertTrue((config.work_dir(got) / "audio16k.wav").exists())
        self.assertIn(str(self.b), config.library())
        # nothing is left to transcribe
        an = config.load_json(config.work_dir(got) / "analysis.json")
        worker.add_transcript(got, items.needed_windows(items.load_state(got)), an["duration"], lambda *x: None)

    def test_without_audio_finds_a_renamed_recording(self):
        pkg = self.send(self.rec, "x", audio=False)
        self.assertNotIn(NAME, zipfile.ZipFile(pkg).namelist())
        shutil.copy(self.rec, self.b / "اسم آخر.wav")
        r = self.receive(pkg, self.b)
        self.assertEqual(r["file"], str(self.b / "اسم آخر.wav"))
        self.assertEqual(len(items.load_state(self.b / "اسم آخر.wav")["items"]), 3)

    def test_without_audio_refuses_another_recording(self):
        pkg = self.send(self.rec, "x", audio=False)
        self.assertEqual(self.receive(pkg, self.b)["missing"], "absent")
        tone(self.b / NAME, freq=300)          # the same name and size, other content
        self.assertEqual(self.receive(pkg, self.b)["missing"], "different")
        self.assertFalse((self.b / ".tanqih" / NAME / "state.json").exists())

    def test_with_audio_never_overwrites(self):
        tone(self.b / NAME, freq=300)
        before = (self.b / NAME).read_bytes()
        r = self.receive(self.send(self.rec, "x"), self.b)
        self.assertEqual(Path(r["file"]).name, "درس 01 (2).wav")
        self.assertEqual((self.b / NAME).read_bytes(), before)
        self.assertNotEqual(self.send(self.rec, "x"), self.send(self.rec, "x"))

    def test_round_trip(self):
        self.receive(self.send(self.rec, "out"), self.b)
        got = self.b / NAME
        self.edit(got, 0, status="approved")
        self.edit(self.rec, 1, status="kept")                     # the coordinator worked meanwhile
        r = self.receive(self.send(got, "back", audio=False), self.a)
        self.assertEqual((r["taken"], r["new"], r["conflicts"]), (1, 0, []))
        self.assertEqual([self.item(self.rec, n)["status"] for n in range(3)], ["approved", "kept", "proposed"])
        # the reviewer changes their mind and sends again
        old = self.send(got, "old", audio=False)
        self.edit(got, 0, status="kept")
        self.assertEqual(self.receive(self.send(got, "again", audio=False), self.a)["taken"], 1)
        self.assertEqual(self.item(self.rec, 0)["status"], "kept")
        # an older package of theirs, imported late, undoes nothing
        self.assertEqual(self.receive(old, self.a)["taken"], 0)
        self.assertEqual(self.item(self.rec, 0)["status"], "kept")
        self.assertTrue(list((config.work_dir(self.rec) / "backups").glob("*.json")))

    def test_conflict_is_reported(self):
        self.receive(self.send(self.rec, "out"), self.b)
        got = self.b / NAME
        self.edit(got, 0, status="approved")
        self.edit(self.rec, 0, status="kept")
        pkg = self.send(got, "back", audio=False)
        r = self.receive(pkg, self.a)
        self.assertEqual((r["taken"], len(r["conflicts"])), (0, 1))
        self.assertEqual(self.item(self.rec, 0)["status"], "kept")
        self.receive(pkg, self.a, prefer=True)
        self.assertEqual(self.item(self.rec, 0)["status"], "approved")

    def test_second_reviewer_does_not_undo_the_first(self):
        c = self.root / "c"
        c.mkdir()
        pkg = self.send(self.rec, "out")
        self.receive(pkg, self.b), self.receive(pkg, c)
        self.edit(self.b / NAME, 0, status="approved")
        self.edit(c / NAME, 1, status="approved")
        self.receive(self.send(self.b / NAME, "b", audio=False), self.a)
        r = self.receive(self.send(c / NAME, "c", audio=False), self.a)
        self.assertEqual((r["taken"], r["conflicts"]), (1, []))
        self.assertEqual([self.item(self.rec, n)["status"] for n in (0, 1)], ["approved", "approved"])
        # both decided the same item, each in their own way: reported, not silently replaced
        self.edit(c / NAME, 0, status="kept")
        r = self.receive(self.send(c / NAME, "c2", audio=False), self.a)
        self.assertEqual((r["taken"], len(r["conflicts"])), (0, 1))

    def test_added_and_deleted_items(self):
        self.receive(self.send(self.rec, "out"), self.b)
        got = self.b / NAME
        st = items.load_state(got)
        new = {**copy.deepcopy(st["items"][0]), "id": "M1", "source": "manual", "start": 18, "end": 19, "status": "approved"}
        items.save_state(got, {**st, "items": st["items"] + [new]})
        self.assertEqual(self.receive(self.send(got, "1", audio=False), self.a)["new"], 1)
        items.save_state(got, st)               # the reviewer deletes it again
        self.assertEqual(self.receive(self.send(got, "2", audio=False), self.a)["removed"], 1)
        self.assertEqual(len(items.load_state(self.rec)["items"]), 3)

    def test_paths_and_exports_stay_home(self):
        st = items.load_state(self.rec)
        st["renders"] = [{"file": str(self.a / "منقح" / "x.wav")}]
        items.save_state(self.rec, st)
        with zipfile.ZipFile(self.send(self.rec, "x", audio=False)) as z:
            for n in z.namelist():
                if n.endswith(".json"):
                    self.assertNotIn(self.root.name, z.read(n).decode("utf-8"), n)

    def test_open_page_does_not_save_over_an_import(self):
        self.receive(self.send(self.rec, "out"), self.b)
        self.edit(self.b / NAME, 0, status="approved")
        page = items.load_state(self.rec)
        self.receive(self.send(self.b / NAME, "back", audio=False), self.a)
        saved = server.merge_save(items.load_state(self.rec), json.loads(json.dumps(page)))
        self.assertEqual(saved["items"][0]["status"], "approved")

    def test_bad_packages(self):
        bad = self.root / "bad.zip"
        bad.write_bytes(b"PK not a zip")
        self.assertRaises(share.PackageError, share.import_package, bad)
        with zipfile.ZipFile(bad, "w") as z:
            z.writestr("hello.txt", "hi")
        self.assertRaises(share.PackageError, share.import_package, bad)
        # a name that points outside the folder stays inside it
        pkg = self.send(self.rec, "x")
        evil = self.root / "evil.zip"
        with zipfile.ZipFile(pkg) as src, zipfile.ZipFile(evil, "w") as z:
            for n in src.namelist():
                data = src.read(n)
                if n == share.MANIFEST:
                    data = data.decode("utf-8").replace(NAME, "../../evil.wav").encode("utf-8")
                z.writestr(n.replace(NAME, "../../evil.wav"), data)
        config.save_json(config.config_dir() / "library.json", {"folders": []})
        r = share.import_package(evil, dest=self.b)["files"][0]
        self.assertEqual(Path(r["file"]).parent, self.b)
        # cut short on the way
        cut = self.root / "cut.zip"
        cut.write_bytes(pkg.read_bytes()[:-2000])
        self.assertRaises(share.PackageError, share.import_package, cut)

    def test_unprepared_is_refused(self):
        tone(self.a / "درس 02.wav")
        self.assertRaises(share.PackageError, share.export, [self.a / "درس 02.wav"])

    def test_running_program_notices_an_update(self):
        self.assertEqual(server.code_stamp(), server.STARTED_WITH)
        with self.assertRaisesRegex(ValueError, "شغّله من جديد"):
            server.media_of("export")           # what a program from before the packages made of the request

    def test_picker_returns_an_arabic_path(self):
        script, env = server.PICK_SCRIPT, os.environ.pop("PYTHONUTF8", None)
        try:
            server.PICK_SCRIPT = "import sys; sys.stdout.write(PICK)"
            self.assertEqual(server.pick(ascii("D:/دروس/حزمة.zip")), "D:/دروس/حزمة.zip")
        finally:
            server.PICK_SCRIPT = script
            if env is not None:
                os.environ["PYTHONUTF8"] = env

    def test_transcripts_are_joined(self):
        def w(s):
            return {"w": "x", "s": s, "e": s + 0.5, "p": 1}
        mine = {"windows": [[0, 10]], "words": [w(1), w(9)], "segments": []}
        self.assertTrue(share.merge_transcripts(mine, {"windows": [[5, 20]], "words": [w(9), w(15)], "segments": []}))
        self.assertEqual([x["s"] for x in mine["words"]], [1, 9, 15])
        self.assertEqual(items.subtract([0, 20], mine["windows"]), [])


if __name__ == "__main__":
    unittest.main()
