"""Every Arabic text of the interface has an English one in tanqih/ui/i18n.js."""
import re
import unittest
from html.parser import HTMLParser
from pathlib import Path

from tanqih.cutlist import CATEGORY_NAMES

UI = Path(__file__).resolve().parents[1] / "tanqih" / "ui"
ARABIC = re.compile("[\u0621-\u064a،؟]")


def plain(js):
    """A JavaScript string as it reads when the program runs."""
    return js.replace("\\n", "\n").replace("\\\\", "\\").strip()


def fragments(html):
    """The Arabic texts between and inside the tags, as H in i18n.js finds them."""
    for part in re.split(r"(<[^>]*>)", html):
        yield from re.findall(r'"([^"]*)"', part) if part.startswith("<") else [part]


def app_texts(src):
    """The texts given to T and H: '...' or `...`, with {} for each value."""
    def template(i):
        text = ""
        while src[i] != "`":
            if src.startswith("${", i):
                i, depth = i + 2, 1
                while depth:
                    if src[i] == "`":
                        i = template(i + 1)[1]
                    elif src[i] in "'\"":
                        i = src.index(src[i], i + 1)
                    depth += {"{": 1, "}": -1}.get(src[i], 0)
                    i += 1
                text += "{}"
            else:
                text, i = text + src[i], i + 1
        return text, i

    for m in re.finditer(r"(?<![\w$.])([TH])(?:\('((?:[^'\\]|\\.)*)'|`)", src):
        text = m[2] if m[2] is not None else template(m.end())[0]
        yield from fragments(text) if m[1] == "H" else [text]


class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.texts = []

    def handle_starttag(self, tag, attrs):
        self.texts += [v for k, v in attrs if v and k in ("title", "placeholder", "aria-label")]

    def handle_data(self, data):
        if self.lasttag not in ("script", "style"):
            self.texts.append(" ".join(data.split()))


def wanted():
    page = Page()
    page.feed((UI / "index.html").read_text(encoding="utf-8"))
    texts = [t.strip() for t in page.texts]
    texts += [plain(t) for t in app_texts((UI / "app.js").read_text(encoding="utf-8"))]
    return {t for t in texts if ARABIC.search(t)}


def table():
    src = (UI / "i18n.js").read_text(encoding="utf-8")
    return [plain(k) for k in re.findall(r"^  '(.*?)': ", src, re.M)]


class Translations(unittest.TestCase):
    def test_every_text_is_translated(self):
        self.assertGreater(len(wanted()), 300)
        self.assertEqual(sorted(wanted() - set(table())), [])

    def test_every_category_is_translated(self):
        self.assertEqual(set(CATEGORY_NAMES) - set(table()), set())

    def test_no_text_is_given_twice(self):
        keys = table()
        self.assertEqual(sorted({k for k in keys if keys.count(k) > 1}), [])


if __name__ == "__main__":
    unittest.main()
