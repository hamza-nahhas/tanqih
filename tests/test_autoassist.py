"""The button that lets an assistant set the edges, with a stand-in for its program."""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

TMP = tempfile.mkdtemp(prefix="tanqih-test-")
os.environ["APPDATA"] = TMP                 # keep the real settings untouched
os.environ["XDG_CONFIG_HOME"] = TMP
os.environ["HOME"] = TMP

import numpy as np  # noqa: E402

from tanqih import assist, autoassist, config, items, server  # noqa: E402
from tanqih.config import DEFAULTS, save_json, work_dir  # noqa: E402

AN = {"duration": 600.0, "pauses": [], "speech_db": -20.0, "pause_threshold_db": -40.0,
      "floor_db": -60.0, "overview": [], "overview_step": 0.5}

# Answers every item in the text it reads, and proposes one more.
FAKE = r"""
import json, re, sys
sys.stdin.reconfigure(encoding="utf-8")
ids = re.findall(r"=== البند (\S+) ===", sys.stdin.read())
out = [{"id": i, "start": "0:01:10", "end": "0:01:14", "confidence": "high", "reason": "قال “كذا”"} for i in ids]
out.append({"id": "new-1", "label": "سعال", "start": "0:05:00", "end": "0:05:02"})
reply = "```json\n" + json.dumps(out) + "\n```"
print(json.dumps({"is_error": False, "result": reply, "status": "SUCCESS", "response": reply}))
"""
SIGNED_OUT = r"""
import json, sys
sys.stdin.read()
print(json.dumps({"is_error": True, "result": "Not logged in · Please run /login",
                  "status": "ERROR", "error": "authentication required"}))
print("Error: Not logged in. Run `codex login`", file=sys.stderr)
sys.exit(1)
"""


class AutoAssist(unittest.TestCase):
    def setUp(self):
        self.media = Path(tempfile.mkdtemp(dir=TMP)) / "درس.mp3"
        self.media.write_bytes(b"")
        st = {"items": [], "list": {"text": "0:01:00 مزح\n0:02:00 مزح\n0:03:00 مزح\n0:04:00 مزح", "remaining": False}}
        items.merge_list(st, AN)
        st["items"][1]["status"] = "approved"
        st["items"][2]["edited"] = True
        items.save_state(self.media, st)
        d = work_dir(self.media)
        save_json(d / "analysis.json", AN)
        save_json(d / "transcript.json", {"windows": [[0, 600]], "words": [], "segments": []})
        np.save(d / "frame_db.npy", np.full(30000, -30.0, dtype=np.float32))
        self.ids = [i["id"] for i in st["items"]]

    def run_with(self, code, ids=None, who="sonnet"):
        fake = Path(TMP) / "fake_claude.py"
        fake.write_text(code, encoding="utf-8")
        with mock.patch.object(autoassist, "command", lambda *a: [sys.executable, "-X", "utf8", str(fake)]), \
                mock.patch.object(autoassist, "find", lambda who: "x"), mock.patch("builtins.print") as out, mock.patch("signal.signal"):
            autoassist.run(self.media, lambda *a: None, who, ids)
        res = next(c.args[0] for c in out.call_args_list if c.args[0].startswith("RESULT "))
        return json.loads(res[7:]), {i["id"]: i for i in items.load_state(self.media)["items"]}

    def test_only_open_items_change(self):
        res, now = self.run_with(FAKE)
        self.assertEqual((res["applied"], res["failed"]), (3, 0))            # two open items and the extra one
        self.assertEqual((now[self.ids[0]]["start"], now[self.ids[0]]["proposed_by"]), (70.0, "ai"))
        self.assertEqual((now[self.ids[1]]["start"], now[self.ids[1]]["status"]), (120.0, "approved"))
        self.assertEqual(now[self.ids[2]]["start"], 180.0)
        self.assertEqual(len(now), 5)
        self.assertTrue(list((work_dir(self.media) / "backups").glob("state-*.json")))
        self.assertFalse((work_dir(self.media) / "state.lock").exists())
        self.assertEqual(len(self.run_with(FAKE)[1]), 5)                     # again: the extra one is not repeated

    def test_chosen_item_only(self):
        _, now = self.run_with(FAKE, {self.ids[3]})
        self.assertEqual((now[self.ids[0]]["start"], now[self.ids[3]]["start"]), (60.0, 70.0))

    def test_measured_silences_are_left_out(self):
        it = {"status": "proposed", "source": "auto", "category": "سكتة"}
        self.assertFalse(autoassist.for_assistant(it))
        self.assertTrue(autoassist.for_assistant({**it, "source": "list"}))

    def test_decided_while_reading(self):
        with mock.patch.object(autoassist, "_known", lambda *a: True):
            rep = autoassist.apply_reply(self.media, AN, self.ids[:2],
                                         [{"id": self.ids[1], "start": "0:02:30", "end": "0:02:40"}])
        self.assertEqual((rep["applied"], rep["decided"], rep["failed"]), (0, 1, 1))
        self.assertEqual(items.load_state(self.media)["items"][1]["start"], 120.0)

    def test_signed_out(self):
        for who, name in (("opus", "Claude Code"), ("astra", "Codex"), ("helium", "Antigravity CLI")):
            with self.assertRaises(SystemExit) as e:
                self.run_with(SIGNED_OUT, who=who)
            self.assertIn(name + " غير مسجَّل الدخول", str(e.exception))

    def test_models(self):
        with mock.patch.object(autoassist, "find", lambda program: "x" if program == "claude" else None):
            self.assertEqual(autoassist.available(), ["sonnet", "opus"])
            for key in ("sonnet", "opus"):
                cmd = autoassist.command(key, TMP)
                self.assertEqual(cmd[cmd.index("--model") + 1], key)
        self.assertIn(DEFAULTS["assist_model"], autoassist.MODELS)

    def test_a_saved_hydrogen_becomes_helium(self):
        for saved, now in (("hydrogen", "helium"), ("opus", "opus")):
            with mock.patch.object(config, "load_json", lambda *a: {"assist_model": saved}):
                self.assertEqual(config.settings()["assist_model"], now)

    def test_the_item_says_which_model(self):
        self.assertEqual(self.run_with(FAKE, who="opus")[1][self.ids[0]]["proposed_name"], "Opus")
        res, now = self.run_with(FAKE, who="helium")
        self.assertEqual((res["who"], now[self.ids[0]]["proposed_name"], now[self.ids[0]]["start"]),
                         ("Helium", "Helium", 70.0))

    def test_chatgpt_reads_only_the_message(self):
        with mock.patch.object(autoassist, "find", lambda program: "codex"):
            cmd = autoassist.command("astra", TMP)
        self.assertEqual((cmd[cmd.index("--model") + 1], cmd[cmd.index("--sandbox") + 1]), ("gpt-6.3-astra", "read-only"))
        off = {b for a, b in zip(cmd, cmd[1:]) if a == "--disable"}
        self.assertLessEqual({"shell_tool", "unified_exec", "view_image", "apps", "plugins", "hooks"}, off)
        self.assertIn("--ignore-user-config", cmd)

    def test_chatgpt_answer(self):
        said = [{"type": "item.completed", "item": {"type": "agent_message", "text": t}} for t in ("أقرأ", "[]")]
        lines = [{"type": "thread.started"}, *said, {"type": "turn.completed"}]
        read = lambda events: autoassist._read("chatgpt", "\n".join(json.dumps(e) for e in events))
        self.assertEqual(read(lines), ("[]", False))                         # the last message is the answer
        self.assertEqual(read([*said, {"type": "turn.failed", "error": {"message": "usage limit"}}]),
                         ("usage limit", True))
        self.assertEqual(read([{"type": "thread.started"}]), ("", True))

    def test_gemini_may_use_no_tool(self):
        with mock.patch.object(autoassist, "find", lambda program: "agy"):
            cmd = autoassist.command("helium", TMP)
        self.assertEqual(cmd[cmd.index("--model") + 1], "gemini-helium-high")
        conf = json.loads(Path(cmd[cmd.index("--settings") + 1]).read_text(encoding="utf-8"))
        self.assertEqual(conf["permissions"]["allow"], [])
        for action in ("read_file", "write_file", "command", "read_url", "mcp"):
            self.assertIn(action + "(*)", conf["permissions"]["deny"])

    def test_stale_page_does_not_undo_a_second_run(self):
        page = items.load_state(self.media)
        page["items"][0].update(proposed_by="ai", proposed_at=1.0, start=61.0)
        disk = json.loads(json.dumps(page))
        disk["items"][0].update(proposed_at=2.0, start=70.0)
        self.assertEqual(server.merge_save(disk, page)["items"][0]["start"], 70.0)

    def test_automatic_item_needs_only_its_window(self):
        it = {"source": "auto", "approx": [300, 302], "window": [280, 322]}
        tr = {"windows": [[250, 330]]}
        self.assertEqual(assist.item_ranges(it, tr, 600.0), ([[250, 330]], [[280, 322]]))
        self.assertEqual(assist.item_ranges(it, {"windows": []}, 600.0), ([[280, 322]], [[280, 322]]))
        it = {"source": "ai", "approx": [300, 302], "window": [240, 362]}      # its wide window is only for the page
        self.assertEqual(assist.item_ranges(it, tr, 600.0)[1], [[280, 322]])


if __name__ == "__main__":
    unittest.main()
