"""Sorting list items into cuts and benefits before the review."""
import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

TMP = tempfile.mkdtemp(prefix="tanqih-test-")
os.environ["APPDATA"] = TMP                 # keep the real settings untouched
os.environ["XDG_CONFIG_HOME"] = TMP
os.environ["HOME"] = TMP

from tanqih import cutlist, items, render  # noqa: E402

# A list as the marking bot writes it: buttons, typed notes, and a typed range ended with «تم».
BOT_LIST = """# اختيارات ابن تيمية في التفسير - السابع والعشرون — 2026-12-20
# المدة حسب البوت 0س 10د 0ث

0:00:30 فطرة الله — لا تبديل لخلق الله
0:00:40 مزح
0:01:00 عطسة / سعال
0:02:00 كلام جميل مفصل عن سورة الروم
0:03:00 - 0:05:00 واذكرن ما يتلى في بيوتكن (يراجع)
0:06:00 فائدة
0:07:00 تدبر سكوت
0:08:00 مزح (وصلت دفعة واحدة، يراجع)
0:09:00 بث / أجهزة — رنين هاتف
"""


def analysis(duration=600.0):
    return {"duration": duration, "pauses": [], "speech_db": -20.0, "pause_threshold_db": -40.0,
            "floor_db": -60.0, "overview": [], "overview_step": 0.5}


def by_label(st, start):
    return next(i for i in st["items"] if i["label"].startswith(start))


class Kinds(unittest.TestCase):
    def test_guess_sorts_only_plain_kind_names(self):
        rows, _ = cutlist.parse_text(BOT_LIST)
        self.assertEqual([items.default_kind(r) for r in rows], [
            "",          # فطرة الله — لا تبديل لخلق الله
            "cut",       # مزح
            "cut",       # عطسة / سعال
            "",          # كلام جميل مفصل: «كلام» in a free note is not «كلام جانبي»
            "",          # واذكرن ما يتلى (يراجع)
            "benefit",   # فائدة
            "",          # تدبر سكوت: nor is «سكوت» a silence
            "cut",       # مزح (وصلت دفعة واحدة، يراجع)
            "cut",       # بث / أجهزة — رنين هاتف
        ])

    def test_ids_match_merge(self):
        rows, _ = cutlist.parse_text(BOT_LIST + "0:00:40 مزح\n")      # a repeated line gets its own id
        ids = items.row_ids(rows)
        self.assertEqual(len(set(ids)), len(ids))
        st = {"items": [], "list": {"text": BOT_LIST + "0:00:40 مزح\n"}}
        items.merge_list(st, analysis())
        self.assertEqual(sorted(i["id"] for i in st["items"]), sorted(ids))

    def test_merge_applies_the_sorting(self):
        rows, _ = cutlist.parse_text(BOT_LIST)
        ids = dict(zip((r["label"] for r in rows), items.row_ids(rows)))
        st = {"items": [], "list": {"text": BOT_LIST, "kinds": {
            ids["فطرة الله — لا تبديل لخلق الله"]: "benefit",
            ids["كلام جميل مفصل عن سورة الروم"]: "benefit",
            ids["تدبر سكوت"]: "cut",
        }}}
        items.merge_list(st, analysis())
        k = {i["label"][:9]: (items.kind_of(i), i["category"], i["status"]) for i in st["items"]}
        self.assertEqual(k["فطرة الله"], ("benefit", "فائدة", "pending"))
        self.assertEqual(k["كلام جميل"], ("benefit", "فائدة", "pending"))   # not كلام جانبي, and never cut
        self.assertEqual(k["تدبر سكوت"][0], "cut")
        self.assertEqual(k["واذكرن ما"], ("", "يراجع", "pending"))         # nobody sorted it: it waits
        self.assertEqual(k["مزح"], ("cut", "مزح", "pending"))               # a single time: its range is to be found

    def test_benefit_is_never_cut_and_goes_to_the_benefits_file(self):
        st = {"items": [], "list": {"text": BOT_LIST}}
        items.merge_list(st, analysis())
        ben = by_label(st, "فائدة")
        ben["status"] = "approved"                     # even if something marks it approved
        self.assertFalse(items.is_cut(ben))
        self.assertFalse(items.is_benefit_done(ben))
        ben["status"] = "kept"                         # «حُددت»
        self.assertTrue(items.is_benefit_done(ben))
        un = by_label(st, "واذكرن")
        un["status"] = "approved"
        self.assertFalse(items.is_cut(un), "an unsorted item is never cut")
        joke = by_label(st, "مزح")
        joke["status"] = "approved"
        self.assertEqual(render.merged_cuts(st["items"], 600.0), [[joke["start"], joke["end"]]])

    def test_changing_kind_restarts_the_decision(self):
        it = {"category": "مزح", "status": "approved", "point": False, "action": "cut", "kind": "cut"}
        items.set_kind(it, "benefit")
        self.assertEqual((it["category"], it["status"]), ("فائدة", "pending"))
        items.set_kind(it, "cut")
        self.assertEqual((it["category"], it["status"]), ("مزح", "proposed"))

    def test_older_states_keep_their_decisions(self):
        """Items prepared before sorting existed have no kind: a فائدة is a benefit, the rest cuts.
        Decided ones stay as they were; undecided ones get the guess."""
        st = {"items": [], "list": {"text": BOT_LIST}}
        items.merge_list(st, analysis())
        for it in st["items"]:
            it.pop("kind")
            it["category"] = "مزح" if it["category"] == "يراجع" else it["category"]
        done = by_label(st, "فطرة الله")
        done["status"], done["category"] = "approved", "كلام جانبي"
        old_ben = by_label(st, "فائدة")
        old_ben["category"], old_ben["status"] = "فائدة", "approved"     # once: cut and kept as a benefit
        self.assertTrue(items.is_cut(old_ben) and items.is_benefit_done(old_ben))
        items.merge_list(st, analysis())
        self.assertEqual((done["status"], items.kind_of(done)), ("approved", "cut"))
        self.assertEqual(items.kind_of(by_label(st, "واذكرن")), "")
        # the list dialog sends back the kinds it shows: an older decided item keeps its decision
        rows, _ = cutlist.parse_text(BOT_LIST)
        st["list"]["kinds"] = {iid: items.kind_of(next(i for i in st["items"] if i["id"] == iid))
                               for iid in items.row_ids(rows)}
        items.merge_list(st, analysis())
        self.assertEqual(done["status"], "approved")


if __name__ == "__main__":
    unittest.main()
