"""Optional UI regression checks. Run with Python and Playwright Chromium installed."""

import io
import math
import os
import wave
from array import array
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import sync_playwright

UI = Path(__file__).resolve().parents[1] / "tanqih" / "ui"
labels = ["سكتة", "كلام جانبي", "سعال", "مقاطعة", "إعادة السؤال", "فائدة"]
items = [
    {
        "id": str(n),
        "n": n + 1,
        "start": t,
        "end": t + length,
        "window": [max(0, t - 20), t + 45],
        "label": labels[n],
        "category": labels[n],
        "kind": "benefit" if n == 5 else "cut",
        "status": status,
        "confidence": "high",
        "action": "cut",
        "approx": [t, t + length],
        "reason": "استمع إلى الوصلة بين آخر الكلام وبداية الجملة التالية.",
        "raw": {"start": str(t)},
    }
    for n, (t, length, status) in enumerate(
        [
            (15, 2, "approved"),
            (19, 4, "proposed"),
            (24, 1, "approved"),
            (46, 2, "proposed"),
            (76, 25, "proposed"),
            (150, 12, "pending"),
        ]
    )
]
state = {"items": items, "duration": 210}
words = (
    "تحدثنا في الدرس الماضي عن أهمية العلم وسنبدأ اليوم بالحديث عن آداب طلب العلم "
    "ومكانة العلماء وكيف يستفيد الطالب من الوقت ويحرص على المراجعة " * 25
).split()
data = {
    "name": "الدرس الخامس · آداب طلب العلم.mp3",
    "state": state,
    "transcript": {
        "windows": [[0, 210]],
        "words": [
            {"s": i * 0.4, "e": i * 0.4 + 0.31, "w": w, "p": 0.99}
            for i, w in enumerate(words)
        ],
    },
    "analysis": {
        "duration": 210,
        "overview": [-20 - i % 23 for i in range(2100)],
        "overview_step": 0.1,
        "floor_db": -65,
        "speech_db": -20,
        "pauses": [[15, 17], [46, 48]],
    },
}
requests = []
fail = set()
errors = []


def clip_bytes(length):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as out:
        out.setparams((1, 2, 8000, 0, "NONE", ""))
        frames = round(length * 8000)
        out.writeframes((samples * (int(length) + 1))[: frames * 2])
    return buf.getvalue()


def route(r):
    url = urlparse(r.request.url)
    path = url.path
    if not path.startswith("/api/"):
        return r.fulfill(path=UI / (path.split("/")[-1] or "index.html"))
    requests.append(path)
    if path in fail:
        return r.fulfill(status=500, json={"error": "test"})
    if path.startswith("/api/clip"):
        q = parse_qs(url.query)
        a, b = (float(q[k][0]) for k in ("from", "to"))
        return r.fulfill(body=clip_bytes(b - a), content_type="audio/wav")
    if path == "/api/peaks/a":
        return r.fulfill(body=bytes([156, 100]) * (210 * 200))
    if path == "/api/audio/a":
        return r.fulfill(body=clip_bytes(210), content_type="audio/wav")
    if path == "/api/save/a":
        data["state"] = r.request.post_data_json
        if "refined" in fail:
            fail.remove("refined")
            refined = data["state"]["items"][4]
            refined.update(start=75, proposed_by="ai", proposed_at=1)
            return r.fulfill(json={"ok": True, "replaced": [refined]})
    result = {
        "/api/settings": {
            "settings": {"output_format": "same"},
            "models": [],
            "categories": labels,
            "stale": False,
        },
        "/api/library": [
            {
                "name": "الدروس",
                "path": "D:/Demo",
                "exists": True,
                "files": [
                    {
                        "id": "a",
                        "name": data["name"],
                        "duration": 210,
                        "prepared": True,
                        "items": 6,
                        "open": 3,
                        "cuts": 5,
                        "cuts_done": 2,
                        "benefits": 1,
                        "benefits_done": 0,
                        "has_list": True,
                        "list_rows": 6,
                    },
                    {
                        "id": "b",
                        "name": "الدرس السادس.mp3",
                        "prepared": False,
                        "has_list": True,
                        "list_rows": 12,
                    },
                    {
                        "id": "c",
                        "name": "الدرس السابع.mp3",
                        "prepared": False,
                        "has_list": False,
                    },
                ],
            }
        ],
        "/api/file/a": data,
        "/api/check/a": {"review": "v", "output": "D:/Demo", "warnings": []},
    }.get(path, {})
    r.fulfill(json=result)


samples = array(
    "h",
    (
        int(
            12000
            * math.sin(i * 0.16)
            * math.sin(i * 0.0008) ** 2
            * math.cos(i * 0.0024)
        )
        for i in range(8000)
    ),
).tobytes()
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get("TANQIH_TEST_CHROMIUM"))
    p = browser.new_page(viewport={"width": 1366, "height": 768}, color_scheme="dark")
    p.set_default_timeout(3500)
    p.on("pageerror", lambda e: (errors.append(e), print(e)))
    p.route("**/*", route)
    p.goto("http://tanqih.test/")
    p.wait_for_selector("table.files")

    def at(selector, t, y):
        """The screen position of a time, on the close view."""
        box = p.locator(selector).bounding_box()
        return box["x"] + p.evaluate("t => t2x(t)", t), box["y"] + y

    def pull(start, end):
        p.mouse.move(*start)
        p.mouse.down()
        p.mouse.move((start[0] + end[0]) / 2, end[1])
        p.mouse.move(*end)
        p.mouse.up()

    def opened(n):
        p.wait_for_function("id => S.cur && S.cur.id === id", arg=str(n))

    def playing(expression="run.segs"):
        p.wait_for_function("run && (run.rate !== 1 || run.line.length)")
        return p.evaluate(expression)

    p.click('[data-a="review"]')
    p.wait_for_function("S.peaks")
    opened(1)  # the first item that is not decided, with the list open
    assert p.is_visible("#side") and p.locator("#list li").count() == 6
    assert "كلام جانبي" in p.inner_text("#list li.sel")
    p.keyboard.press("ArrowDown")
    opened(2)
    p.keyboard.press("ArrowUp")
    opened(1)

    # What is heard: after the cuts, or the original; also switched while listening.
    p.evaluate("playFrom(14)")
    assert playing() == [[14, 15], [17, 19], [23, 24], [25, 210]]
    assert p.evaluate("run.line.every((x, i, l) => !i || Math.abs(x.at - l[i-1].at - l[i-1].b + l[i-1].a) < 1e-6)")
    p.keyboard.press("t")
    assert len(playing()) == 1 and not p.evaluate("S.after")
    p.keyboard.press("t")
    assert len(playing()) > 1
    p.keyboard.press("Space")
    assert p.evaluate("run") is None
    p.click("#bSeam")
    assert playing() == [[13, 15], [17, 19], [23, 24], [25, 28]]
    p.keyboard.press("t")
    assert len(playing()) == 1 and p.evaluate("run.fixed")
    p.keyboard.press("Space")
    p.keyboard.press("t")
    p.evaluate("playFrom(20)")  # a place chosen inside the cut is heard
    assert playing()[0] == [20, 24]
    p.keyboard.press("Space")
    p.keyboard.press("r")
    assert playing("run.fixed")
    p.keyboard.press("r")
    p.keyboard.press("Space")
    p.click("#bSpeed")
    p.keyboard.press("Space")
    p.wait_for_function("run && run.rate === 1.25 && !el.paused")
    p.keyboard.press("Space")
    p.evaluate("setSpeed(1)")

    # Enter must activate the focused control. Holding Enter must make only one decision.
    p.focus("#dKeep")
    p.keyboard.press("Enter")
    opened(3)
    assert playing("run.fixed")  # the next join is heard at once
    assert p.evaluate("S.items[1].status") == "kept"
    p.keyboard.press("Control+z")
    opened(1)
    p.keyboard.down("Enter")
    opened(3)
    p.keyboard.down("Enter")
    p.keyboard.up("Enter")
    assert p.evaluate("S.items[3].status") == "proposed"

    # Edges: typed, by word, by the grip (without a jump), and never past the other edge.
    p.fill("#tStart", "0:45.1")
    p.press("#tStart", "Enter")
    assert p.evaluate("S.cur.start") == 45.1
    before = p.evaluate("S.cur.end")
    p.click("#edgeEnd [data-d='1']")
    after = p.evaluate("S.cur.end")
    assert before < after < before + 1
    assert playing("run.fixed")
    p.click("#edgeEnd [data-d='-1']", modifiers=["Shift"])
    assert abs(p.evaluate("S.cur.end") - after + 0.1) < 0.011
    p.keyboard.press("Space")
    x, y = at("#wave", p.evaluate("S.cur.end"), 90)
    end, per_px = p.evaluate("[S.cur.end, (S.view[1] - S.view[0]) / wave.clientWidth]")
    p.keyboard.down("Shift")  # freely, to the very place
    pull((x + 8, y), (x + 48, y))
    p.keyboard.up("Shift")
    assert abs(p.evaluate("S.cur.end") - end - 40 * per_px) < 0.03
    assert playing("run.fixed")
    p.keyboard.press("Space")
    assert not p.evaluate("setEdge('start', S.cur.end + 5)")
    p.keyboard.press("Control+z")
    assert abs(p.evaluate("S.cur.end") - end) < 0.001

    # Redo: forward again through what was undone, until something else is changed.
    def faint(button):
        return p.get_attribute(button, "aria-disabled") == "true"

    p.evaluate("stop()")
    base = p.evaluate("[S.cur.id, S.cur.start, S.cur.end]")
    p.evaluate("setEdge('start', S.cur.start - .5); setEdge('end', S.cur.end + .5); stop()")
    moved = p.evaluate("[S.cur.id, S.cur.start, S.cur.end]")
    assert faint("#dRedo") and not faint("#dUndo")
    p.keyboard.press("Control+z")
    p.keyboard.press("Control+z")
    assert p.evaluate("[S.cur.id, S.cur.start, S.cur.end]") == base and not faint("#dRedo")
    p.keyboard.press("Control+Shift+Z")
    p.keyboard.press("Control+y")
    assert p.evaluate("[S.cur.id, S.cur.start, S.cur.end]") == moved and faint("#dRedo")
    p.keyboard.press("Control+y")  # nothing more
    assert p.evaluate("[S.cur.id, S.cur.start, S.cur.end]") == moved
    p.click("#dUndo")
    p.click("#dRedo")
    assert p.evaluate("[S.cur.id, S.cur.start, S.cur.end]") == moved
    p.keyboard.press("Control+z")
    p.click("#addNote")  # looking at the note changes nothing
    p.press("#iNote", "Escape")
    assert p.is_visible("#addNote") and not p.is_visible("#iNote")
    assert not faint("#dRedo")
    p.evaluate("setEdge('end', S.cur.end + 1); stop()")  # another change: the old way forward is gone
    assert faint("#dRedo")
    p.keyboard.press("Control+y")
    p.keyboard.press("Control+z")
    p.keyboard.press("Control+z")
    assert p.evaluate("[S.cur.id, S.cur.start, S.cur.end]") == base
    count = p.evaluate("S.items.length")
    p.evaluate("newCut(120, 122); stop()")  # an added item comes back, and is the one that is open
    added = p.evaluate("S.cur.id")
    p.keyboard.press("Control+z")
    assert p.evaluate("[S.items.length, S.cur.id]") == [count, base[0]]
    p.keyboard.press("Control+y")
    assert p.evaluate("[S.items.length, S.cur.id]") == [count + 1, added]
    p.keyboard.press("Control+z")
    p.keyboard.press("3")  # a decision
    p.keyboard.press("Control+z")
    p.keyboard.press("Control+y")
    assert p.evaluate("[S.cur.id, S.cur.status]") == [base[0], "kept"]
    p.keyboard.press("Control+z")
    assert p.evaluate("[S.cur.id, S.cur.start, S.cur.end]") == base

    # The left hand alone: items, cursor, edges, listening, and decisions that Ctrl+Z takes back.
    p.keyboard.press("Space")
    here = p.evaluate("S.cur.id")
    p.keyboard.press("w")
    p.wait_for_function("id => S.cur.id !== id", arg=here)
    p.keyboard.press("s")
    opened(here)
    p.evaluate("stop(); S.playhead = S.cur.start + 1; draw()")
    at_first = p.evaluate("S.playhead")
    p.keyboard.press("d")
    assert abs(p.evaluate("S.playhead") - at_first - 1) < 0.001
    p.keyboard.press("Shift+a")
    assert abs(p.evaluate("S.playhead") - at_first + 4) < 0.001
    edges = p.evaluate("[S.cur.start, S.cur.end]")
    for key, edge, way in (("z", 0, -1), ("x", 0, 1), ("c", 1, -1), ("v", 1, 1)):
        old = p.evaluate("[S.cur.start, S.cur.end]")
        p.keyboard.press(key)
        new = p.evaluate("[S.cur.start, S.cur.end]")
        assert (new[edge] - old[edge]) * way > 0 and new[1 - edge] == old[1 - edge], key
        p.keyboard.press("Shift+" + key)
        assert abs(p.evaluate("[S.cur.start, S.cur.end]")[edge] - new[edge] - way * 0.1) < 0.011
        p.keyboard.press("Control+z")
        p.keyboard.press("Control+z")
    assert p.evaluate("[S.cur.start, S.cur.end]") == edges
    for key, edge in (("q", "start"), ("e", "end")):
        p.evaluate("stop(); S.playhead = (S.cur.start + S.cur.end) / 2")
        spot = p.evaluate("+S.playhead.toFixed(2)")
        p.keyboard.press(key)
        assert p.evaluate("e => S.cur[e]", edge) == spot
        p.keyboard.press("Control+z")
    p.keyboard.press("f")
    assert playing("run.fixed")
    for key, status in (("1", "approved"), ("3", "kept")):
        p.keyboard.press(key)
        assert p.evaluate("id => S.items.find(i => i.id === id).status", here) == status
        p.keyboard.press("Control+z")
        opened(here)
    p.keyboard.press("2")  # another kind: sorted first, then approved by the same key
    assert p.evaluate("kindOf(S.cur) + S.cur.status") == "benefitpending"
    p.keyboard.press("2")
    assert p.evaluate("id => S.items.find(i => i.id === id).status", here) == "kept"
    p.keyboard.press("Control+z")
    p.keyboard.press("Control+z")
    opened(here)
    p.keyboard.press("5")
    assert p.evaluate("speed") == 1.25
    p.keyboard.press("4")
    p.keyboard.press("Backquote")
    assert not p.is_visible("#side")
    p.keyboard.press("Backquote")
    p.evaluate("stop()")

    # The line of the item: its name is edited in place, the category never makes a benefit, the edges are the user's.
    was_open = p.evaluate("S.cur.id")
    p.evaluate("stop(); selectItem(S.items[1]); S.cur.confidence = 'medium'; delete S.cur.placed; renderHead()")
    name, steps = p.inner_text("#iLabel"), p.evaluate("undoStack.length")
    p.click("#bName")
    assert p.input_value("#iName") == name and p.evaluate("document.activeElement.id") == "iName"
    p.keyboard.type("اسم آخر 1")  # the keys write, they decide nothing
    p.keyboard.press("Escape")
    assert p.inner_text("#iLabel") == name and p.evaluate("undoStack.length") == steps
    p.click("#bName")
    p.keyboard.type("اسم آخر 1")
    p.keyboard.press("Enter")
    assert p.evaluate("[S.cur.id, S.cur.label, S.cur.edited]") == [p.evaluate("S.items[1].id"), "اسم آخر 1", True]
    assert not p.is_visible("#iName") and "اسم آخر 1" in p.inner_text("#list li.sel")
    p.keyboard.press("Control+z")
    assert p.inner_text("#iLabel") == name
    p.click("#bName")
    p.keyboard.type("اسم ثالث")
    p.click("#list li:not(.sel)")  # a click on another item keeps the name, on the item it was written for
    assert p.evaluate("S.items[1].label") == "اسم ثالث" and p.evaluate("S.cur.label") != "اسم ثالث"
    p.evaluate("undo(); stop()")
    assert p.inner_text("#iLabel") == name
    p.click("#bName")
    p.fill("#iName", " ")  # never without a name
    p.keyboard.press("Enter")
    assert p.inner_text("#iLabel") == name
    assert "ثقة متوسطة" in p.text_content("#iMeta")
    kind = p.evaluate("[kindOf(S.cur), S.cur.status]")
    assert "فائدة" not in p.locator("#iCat option").all_inner_texts()
    category = p.evaluate("[...iCat.options].find(o => !o.selected).value")
    p.select_option("#iCat", category)
    assert p.evaluate("S.cur.category") == category and p.evaluate("[kindOf(S.cur), S.cur.status]") == kind
    p.keyboard.press("Escape")
    p.click("#edgeStart [data-d='-1']")
    assert p.evaluate("S.cur.placed") and "ثقة" not in p.text_content("#iMeta")
    p.keyboard.press("Space")
    p.click("#edgeEnd .lbl")
    assert p.evaluate("Math.abs((S.view[0] + S.view[1]) / 2 - S.cur.end) < .01 && S.view[1] - S.view[0] < 7")
    p.keyboard.press("2")
    assert p.evaluate("kindOf(S.items[1])") == "benefit"
    p.evaluate("stop(); selectItem(S.items[1])")
    assert not p.is_visible("#iCat") and p.inner_text("#iStatus").startswith("فائدة")
    for _ in range(3):
        p.evaluate("undo(); stop()")
    p.evaluate("selectItem(S.items[1])")
    assert p.evaluate("[S.cur.label, kindOf(S.cur), S.cur.status]") == [name, *kind]
    p.evaluate("id => selectItem(S.items.find(i => i.id === id))", was_open)

    # A failed save blocks both export and leaving the recording.
    fail.add("/api/save/a")
    p.click("#addNote")
    p.fill("#iNote", "ملاحظة أولى")
    p.press("#iNote", "Escape")
    p.click("#btnRender")
    p.wait_for_selector("#retrySave")
    assert "/api/check/a" not in requests
    p.click("#btnHome")
    p.wait_for_function("location.hash === '#f=a'")
    fail.clear()
    p.click("#retrySave")
    p.wait_for_selector("#retrySave", state="hidden")
    fail.add("refined")
    p.fill("#iNote", "ملاحظة")
    p.wait_for_function("S.items[4].start === 75")
    assert p.evaluate("document.activeElement.id") == "iNote"
    assert not p.is_visible("#retrySave")
    p.press("#iNote", "Escape")
    fail.add("/api/check/a")
    p.click("#btnRender")
    p.wait_for_function(
        "document.querySelector('#toast').textContent.includes('إتمام الفحص')"
    )
    assert not p.is_visible("#ckExport") and "/api/render/a" not in requests
    fail.clear()
    p.click("#btnRender")
    p.wait_for_selector("#ckExport")
    p.keyboard.press("Escape")

    # Search looks in the items and in what was said, and never closes the open item.
    p.fill("#queueSearch", "سعال")
    assert p.locator("#list li").count() == 1 and p.evaluate("S.cur.id") == "3"
    p.fill("#queueSearch", "اهميه العلم")
    hits = p.evaluate("S.hits.length")
    assert hits and p.locator("#list li.said").count() == hits
    assert p.evaluate("S.cur.id") == "3"
    p.press("#queueSearch", "Enter")
    assert p.evaluate("S.cur === null && S.words[S.hits.find(i => S.words[i].s === S.playhead)].w")
    p.press("#queueSearch", "Escape")
    p.keyboard.press("Escape")

    # Filters hide a kind on the map and in the list.
    p.click("#tabs [data-k=cut]")
    assert p.locator("#list li").count() == 1
    p.click("#list li")
    opened(5)
    # A benefit has no join: the button stays in its place, faint, and says why.
    assert p.get_attribute("#bSeam", "aria-disabled") == "true" and not p.is_visible("#dKeep")
    p.keyboard.press("f")
    assert "الفائدة تبقى" in p.inner_text("#toast") and p.evaluate("run") is None
    assert p.is_visible("#dApprove")
    p.click("#tabs [data-k=cut]")
    p.click("#openOnly")
    assert p.locator("#list li").count() == p.evaluate("S.items.filter(isOpen).length")
    p.click("#openOnly")
    p.click("#btnAdd")
    p.focus("#aCancel")
    p.keyboard.press("Enter")
    assert p.evaluate("S.items.length") == 6

    # A place on the map: playback without a decision; an item on the map brings the decision back.
    spot = """t => { const {w, per} = mapSize(), r = map.getBoundingClientRect(), row = Math.floor(t / per);
        return [r.x + MAP_L + (t / per - row) * w, r.y + row * mapH + 18]; }"""
    p.mouse.click(*p.evaluate(spot, 120))
    assert p.evaluate("S.cur === null && Math.abs(S.playhead - 120) < .5")
    assert not p.is_visible("#dApprove") and not p.is_visible("#tStart")
    assert p.is_visible("#bPlay") and p.is_visible("#ab")
    p.keyboard.press("ArrowDown")
    opened(5)
    p.mouse.click(*p.evaluate(spot, 80))
    opened(4)
    assert p.is_visible("#dApprove")
    assert p.evaluate("S.view[0] < S.cur.start && S.view[1] > S.cur.end")

    # The wheel zooms out to the whole recording; the view stays where the reader left it.
    p.mouse.move(*at("#wave", 80, 80))
    for _ in range(12):
        p.mouse.wheel(0, 500)
    p.wait_for_function("S.view[1] - S.view[0] === 210")
    p.click("#zAll")
    p.evaluate("playFrom(76)")
    playing()
    p.evaluate("setSpan(150, 170)")
    p.wait_for_timeout(250)
    assert p.evaluate("S.view[0]") == 150
    p.keyboard.press("Space")

    # Marking a range on the wave adds an item there, and the view does not jump.
    p.evaluate("openPlace(110, 20)")
    view = p.evaluate("S.view")
    pull(at("#wave", 112, 70), at("#wave", 115, 70))
    assert p.is_visible("#selection")
    p.keyboard.press("1")  # as the button does
    p.wait_for_function("S.cur && S.cur.source === 'manual'")
    assert p.evaluate("S.cur.status") == "proposed" and p.evaluate("S.view") == view
    assert abs(p.evaluate("S.cur.start") - 112) < 0.1
    p.once("dialog", lambda d: d.accept())
    p.click("#dDelete")
    assert p.evaluate("S.items.length") == 6

    # The words around the join, and the first reading of a repeated sentence.
    p.evaluate("""() => { const w = 'قال الشيخ يحرص الطالب على وقته لحظة من فضلكم يحرص الطالب على وقته ثم يراجع'.split(' ');
        setTranscript({windows: [[0, 210]], words: w.map((x, i) => ({s: 70 + i, e: 70.8 + i, w: x, p: 1}))});
        selectItem(S.items[4]); S.cur.start = 75.9; S.cur.end = 78.9; renderHead(); draw(); }""")
    assert p.locator("#join .rep").count() == 8
    p.click("#joinNote [data-a=first]")
    assert 71.7 < p.evaluate("S.cur.start") < 72.01 and not p.locator("#join .rep").count()
    p.keyboard.press("t")
    assert "لحظة" in p.inner_text("#join .gone")
    p.keyboard.press("t")

    # The text: an edge pulled over the words, the hidden middle, and the page that follows the cursor.
    p.evaluate("""() => { stop(); setTranscript({windows: [[0, 210]], words: Array.from({length: 500}, (_, i) => ({s: i * .4, e: i * .4 + .3, w: 'كلمة' + i, p: 1}))});
        const it = S.items[4]; it.start = gapBefore(200); it.end = gapAfter(209); selectItem(it); }""")

    def word(i):
        box = p.locator(f"#join [data-i='{i}']").bounding_box()
        return box["x"], box["x"] + box["width"], box["y"] + box["height"] / 2

    def pull_edge(edge, i):
        box = p.locator(f"#join .h[data-edge={edge}]").bounding_box()
        left, right, y = word(i)
        pull((box["x"] + 2, box["y"] + 15), (right if edge == "start" else left, y))

    assert p.locator("#join .run .jw").count() == 10 and not p.locator("#join button").count()
    for edge, i, gap in (("start", 197, "gapBefore"), ("end", 212, "gapAfter"), ("start", 202, "gapBefore"), ("end", 206, "gapAfter")):
        depth = p.evaluate("undoStack.length")
        pull_edge(edge, i)
        assert p.evaluate("e => S.cur[e]", edge) == p.evaluate(f"{gap}({i})"), (edge, i)
        assert p.evaluate("undoStack.length") == depth + 1  # one pull, one step back
        assert playing("run.fixed") and p.evaluate("drag") is None
        p.evaluate("stop()")
    assert p.locator("#join .run .jw").count() == 5
    pull_edge("start", 212)  # never past the other edge
    assert p.evaluate("S.cur.start < S.cur.end")
    for _ in range(4):  # the refused pull is no step
        p.keyboard.press("Control+z")
    assert p.locator("#join .run .jw").count() == 10
    p.evaluate("stop(); S.cur.start = gapBefore(100); S.cur.end = gapAfter(299); selectItem(S.cur)")
    shown = p.locator("#join .run .jw").count()
    height = p.locator("#join").bounding_box()["height"]
    assert 10 < shown < 80 and p.is_visible("#join [data-a=open]")
    p.evaluate("S.playhead = 80; draw()")  # inside the hidden middle: the page turns there, and comes back
    assert p.locator("#join [data-i='200']").count() and not p.locator("#join [data-i='100']").count()
    assert p.locator("#join").bounding_box()["height"] == height
    p.evaluate("S.playhead = S.cur.start - 1; draw()")
    assert p.locator("#join [data-i='100']").count()
    p.click("#join [data-a=open]")
    assert p.locator("#join .run .jw").count() == 200
    p.wait_for_function("document.querySelector('#deck').getBoundingClientRect().bottom <= innerHeight + 1")
    p.click("#join [data-a=close]")
    assert p.locator("#join .run .jw").count() == shown
    p.evaluate("openPlace(130)")
    assert p.locator("#join [data-i='325']").count() and not p.locator("#join .h").count()
    p.click("#join [data-i='327']")
    playing()
    assert abs(p.evaluate("run.segs[0][0]") - 327 * 0.4) < 0.06
    p.wait_for_function("+document.querySelector('#join .now')?.dataset.i >= 328")  # the spoken word is lit
    p.keyboard.press("Space")
    # Words marked in the text do what a range marked on the wave does.
    p.evaluate("stop(); S.cur.start = gapBefore(200); S.cur.end = gapAfter(209); selectItem(S.cur)") if p.evaluate("!!S.cur") else p.evaluate(
        "stop(); S.items[4].start = gapBefore(200); S.items[4].end = gapAfter(209); selectItem(S.items[4])")

    def mark(i, j):
        a, b = word(i), word(j)
        pull(((a[0] + a[1]) / 2, a[2]), ((b[0] + b[1]) / 2, b[2]))
        assert p.evaluate("[...S.sel]") == p.evaluate(f"[gapBefore({min(i, j)}), gapAfter({max(i, j)})]")
        assert p.locator("#join .jw.sel").count() == abs(i - j) + 1 and p.evaluate("run") is None
        bar, line = p.locator("#selection").bounding_box(), word(min(i, j))
        assert bar["y"] + bar["height"] <= line[2] and bar["x"] >= 0  # above the words, not over them

    mark(194, 190)  # backwards, before the item
    assert not p.is_visible("#selFit")
    p.keyboard.press("g")
    assert playing() == [p.evaluate("[...S.sel]")]
    p.evaluate("stop()")
    p.evaluate("window.copyText = async t => { window.copied = t; return true; }; 0")
    p.keyboard.press("Control+c")
    p.wait_for_function("window.copied")
    assert p.evaluate("copied") == " ".join(f"كلمة{i}" for i in range(190, 195))
    p.keyboard.press("Escape")
    assert not p.is_visible("#selection") and not p.locator("#join .jw.sel").count()
    mark(198, 211)  # over the open item: it can take the range
    p.click("#selFit")
    assert p.evaluate("[S.cur.start, S.cur.end]") == p.evaluate("[gapBefore(198), gapAfter(211)]")
    p.evaluate("stop()")
    p.keyboard.press("Control+z")
    assert p.evaluate("S.cur.start") == p.evaluate("gapBefore(200)")
    mark(190, 194)
    p.click("#join [data-i='192']")  # a click plays from the word and lets the marking go
    assert abs(playing("run.segs[0][0]") - 192 * 0.4) < 0.06 and p.evaluate("S.sel") is None
    p.evaluate("stop()")
    count = p.evaluate("S.items.length")
    for key, kind in (("1", "cut"), ("2", "benefit")):
        mark(190, 193)
        p.keyboard.press(key)
        assert p.evaluate("[kindOf(S.cur), S.cur.start, S.cur.end]") == [kind, *p.evaluate("[gapBefore(190), gapAfter(193)]")]
        p.evaluate("stop()")
        p.keyboard.press("Control+z")
        assert p.evaluate("S.items.length") == count
        p.evaluate("selectItem(S.items[4])")
    p.evaluate("openPlace(130)")  # a place outside the list
    assert p.get_attribute("#bCut", "aria-disabled") == "true"
    mark(325, 330)
    assert p.get_attribute("#bCut", "aria-disabled") == "false"
    p.keyboard.press("Escape")
    p.evaluate("openPlace(201)")  # after the last word, and then far from any: a page, and an offer to transcribe
    assert p.locator("#join [data-i='499']").count()
    p.evaluate("S.transcript.windows = [[0, 100]]; S.words = S.words.filter(w => w.e < 100); openPlace(110)")
    assert p.locator("#join [data-i='249']").count()
    p.evaluate("openPlace(180)")
    assert not p.locator("#join .jw").count() and p.is_visible("#joinNote [data-a=transcribe]")
    p.evaluate("S.playhead = 90; draw()")
    assert p.locator("#join .jw").count() and not p.is_visible("#joinNote [data-a=transcribe]")
    p.evaluate("setTranscript({windows: [[0, 210]], words: Array.from({length: 500}, (_, i) => ({s: i * .4, e: i * .4 + .3, w: 'كلمة' + i, p: 1}))})")
    p.evaluate("selectItem(S.items[4]); setSpan(60, 65); draw()")  # near enough: each word under its sound
    assert p.evaluate("wordBoxes.length") >= 10
    # The boxes under the wave: as long as the sound, marked in whole words, and joined to the text by pointing.
    box = p.evaluate("(b => [b.i, b.a, b.b, t2x(S.words[b.i].s), t2x(S.words[b.i].e)])(wordBoxes[4])")
    assert abs(box[1] - box[3]) <= 1.5 and abs(box[2] - box[4]) <= 1.5
    p.evaluate("S.cur.start = gapBefore(200); S.cur.end = gapAfter(209); renderHead(); setSpan(78, 86); draw()")
    lane = p.evaluate("wave.clientHeight - 14")
    mid = "i => wordMid(S.words[i])"
    pull(at("#wave", p.evaluate(mid, 197), lane), at("#wave", p.evaluate(mid, 199), lane))
    assert p.evaluate("[...S.sel]") == p.evaluate("[gapBefore(197), gapAfter(199)]")
    assert p.locator("#join .jw.sel").count() == 3
    p.keyboard.press("Escape")
    p.mouse.move(*at("#wave", p.evaluate(mid, 198), 80))
    assert p.get_attribute("#join .jw.point", "data-i") == "198" and "كلمة198" in p.inner_text("#waveTip")
    p.hover("#join [data-i='205']")
    assert p.evaluate("pointed") == 205 and p.locator("#join .jw.point").count() == 1
    p.mouse.move(5, 5)
    assert p.evaluate("pointed") == -1 and not p.locator("#join .jw.point").count()
    # An edge that is pulled near a word holds on to it; with Shift it goes where the mouse is.
    for shift in (False, True):
        x, y = at("#wave", p.evaluate("S.cur.end"), 80)
        goal = p.evaluate("t2x(gapAfter(211)) - t2x(S.cur.end)")
        if shift:
            p.keyboard.down("Shift")
        pull((x + 5, y), (x + 5 + goal + 5, y))
        p.keyboard.up("Shift")
        assert (p.evaluate("S.cur.end") == p.evaluate("gapAfter(211)")) != shift
        p.evaluate("stop()")
        p.keyboard.press("Control+z")
        p.evaluate("stop(); setSpan(78, 86); draw()")
    p.evaluate("setSpan(40, 140); draw()")
    assert p.evaluate("wordBoxes.length") == 0

    # The strip and the wave share the height, with nothing left empty; a double click undoes it. So for the list.
    def drag_edge(selector, dx, dy):
        box = p.locator(selector).bounding_box()
        x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        pull((x, y), (x + dx, y + dy))

    def heights():
        return p.evaluate("[map.clientHeight, document.querySelector('.waveBox').offsetHeight]")

    p.set_viewport_size({"width": 1366, "height": 960})
    p.wait_for_timeout(100)
    strip, close = heights()
    drag_edge("#mapGrip", 0, -50)
    assert strip - 56 <= heights()[0] <= strip - 44
    assert abs(sum(heights()) - strip - close) <= 1
    assert p.evaluate("document.activeElement === document.body")
    drag_edge("#mapGrip", 0, 900)  # as far as it goes: the wave gives way, the buttons stay
    deck = p.locator("#deck").bounding_box()
    assert abs(deck["y"] + deck["height"] - 960) <= 1 and heights()[1] >= 119
    assert p.evaluate("+localGet('stripHeight') === mapPick && mapPick > 0")
    p.dblclick("#mapGrip")
    assert heights() == [strip, close]
    # The border under the wave: more lines of text or fewer, taken from the wave; the strip stays.
    p.evaluate("S.cur.start = gapBefore(100); S.cur.end = gapAfter(299); selectItem(S.cur)")
    tall = lambda: p.evaluate("document.querySelector('#join').clientHeight")
    said = p.locator("#join .jw").count()
    usual = tall()
    before = heights()
    drag_edge("#textGrip", 0, -70)
    assert tall() == usual + 78 and heights() == [before[0], before[1] - 78]  # it settles on whole lines
    assert p.locator("#join .jw").count() > said * 1.3
    assert p.evaluate("(b => b.scrollHeight <= b.clientHeight + 6)(document.querySelector('#join'))")
    drag_edge("#textGrip", 0, 500)
    assert tall() == 39 and p.locator("#join .jw").count() < said
    drag_edge("#textGrip", 0, -900)  # as far as it goes: the strip gives way too, the buttons stay
    deck = p.locator("#deck").bounding_box()
    assert abs(deck["y"] + deck["height"] - 960) <= 1 and heights()[1] >= 119 and heights()[0] >= 48
    p.set_viewport_size({"width": 1366, "height": 640})  # a choice made in a large window, in a small one
    p.wait_for_function("(b => Math.abs(b.bottom - innerHeight) <= 1)(document.querySelector('#deck').getBoundingClientRect())")
    assert heights()[1] >= 119 and tall() % 39 == 0
    p.set_viewport_size({"width": 1366, "height": 960})
    p.wait_for_timeout(100)
    p.dblclick("#textGrip")
    assert tall() == usual and heights() == before and p.evaluate("+localGet('textHeight')") == 0
    p.click("#join [data-a=open]")
    whole = tall()
    drag_edge("#textGrip", 0, 60)
    assert abs(tall() - whole + 60) <= 1
    p.click("#join [data-a=close]")
    assert tall() == usual
    p.dblclick("#textGrip")
    width = p.locator("#side").bounding_box()["width"]
    drag_edge("#grip", -60, 0)
    assert abs(p.locator("#side").bounding_box()["width"] - width - 60) <= 6
    p.dblclick("#grip")
    p.set_viewport_size({"width": 1366, "height": 768})

    # Focus mode: only the recording, the wave, the text and the buttons; everything is put back on leaving.
    def alone():
        return not any(p.is_visible(s) for s in ("#top", "#mapBar", "#side"))

    p.wait_for_timeout(100)
    strip, close = heights()
    p.click("#bFocus")
    p.wait_for_function("!!document.fullscreenElement")
    assert alone() and sum(heights()) > strip + close + 60 and p.is_visible("#deck #stats")
    p.wait_for_function("(b => Math.abs(b.bottom - innerHeight) <= 1)(document.querySelector('#deck').getBoundingClientRect())")
    drag_edge("#mapGrip", 0, -40)  # its sizes are its own
    assert p.evaluate("+localGet('focus.stripHeight') > 0 && !+localGet('stripHeight')")
    p.keyboard.press("l")
    assert p.is_visible("#side")
    p.keyboard.press("l")
    fail.add("/api/save/a")  # a save that fails is still seen
    p.evaluate("changed()")
    p.wait_for_selector("#deck #retrySave")
    fail.clear()
    p.click("#retrySave")
    p.wait_for_selector("#retrySave", state="hidden")
    p.click("#bOpts")
    p.keyboard.press("Escape")  # closes the menu, and only then leaves
    assert not p.is_visible("#optsPop") and p.evaluate("focused")
    p.keyboard.press("Escape")
    p.wait_for_function("!document.fullscreenElement && !focused")
    p.wait_for_function("h => map.clientHeight === h", arg=strip)
    assert p.is_visible("#side") and p.is_visible("#top #stats") and p.is_visible("#mapBar")
    p.keyboard.press("Shift+F")
    p.wait_for_function("!!document.fullscreenElement")
    assert alone()
    p.evaluate("document.exitFullscreen()")  # left in the browser's own way
    p.wait_for_function("!focused")
    p.evaluate("document.documentElement.requestFullscreen = () => Promise.reject(new Error('no')); 0")
    p.keyboard.press("Shift+F")  # refused: it works inside the window
    assert alone() and p.evaluate("focused")
    p.keyboard.press("Shift+F")
    p.wait_for_function("h => map.clientHeight === h", arg=strip)
    assert p.is_visible("#side") and p.evaluate("localGet('listHidden')") != "1"

    p.keyboard.press("g")
    assert len(playing()) == 1
    for n in range(3):  # decide what is left; then the queue is finished
        if p.evaluate("S.cur"):
            p.keyboard.press("Enter")
    p.wait_for_selector("#empty h3")
    assert p.evaluate("S.cur") is None
    p.keyboard.press("Control+z")
    p.wait_for_function("S.cur")
    last = p.evaluate("S.cur.id")
    p.click("#btnHome")
    p.click("#resume")
    opened(last)
    p.keyboard.press("l")
    assert not p.is_visible("#side")
    p.keyboard.press("l")
    p.click("#btnMore")
    p.click("#mTheme")
    for width, height in ((1024, 700), (700, 900), (1366, 768)):
        p.set_viewport_size({"width": width, "height": height})
        p.wait_for_function("wave.width === wave.clientWidth && map.width === map.clientWidth")
        assert p.evaluate("document.documentElement.scrollWidth") <= width
        deck = p.locator("#deck").bounding_box()
        assert abs(deck["y"] + deck["height"] - height) <= 1  # to the bottom, and no further
    # A long note that is opened in a small window leaves the buttons where they are, under the wave.
    p.set_viewport_size({"width": 1024, "height": 640})
    p.evaluate("S.cur.proposed_by = 'ai'; S.cur.reason = 'سبب طويل '.repeat(80); renderHead()")
    p.click("#why")
    p.wait_for_function("""() => { const b = s => document.querySelector(s).getBoundingClientRect();
        return b('.waveBox').bottom <= b('#deck').top + 1 && b('.waveBox').height >= 119; }""")
    p.click("#why")
    p.set_viewport_size({"width": 1366, "height": 768})
    p.click("#bOpts")
    assert p.is_visible("#context")
    p.click("#bOpts")
    p.click("#btnRender")
    p.click("#ckExport")
    p.wait_for_timeout(200)
    assert "/api/render/a" in requests

    # English: the same place, left to right, with no Arabic but the reviewers' and the speaker's words.
    p.evaluate("selectItem(S.items[1])")
    p.click("#btnMore")
    p.click("#mLang")
    p.wait_for_function("document.dir === 'ltr' && typeof S !== 'undefined' && S.cur && S.peaks")
    opened(1)
    arabic = """() => { const out = [], own = '#btnLang, #mLang, #resume, #iCat, #aCat, #list, #iLabel, #iReason, #join, #fileName, .nm, .fName, .toast, #sLang, script, style';
        const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        while (walk.nextNode()) { const n = walk.currentNode; if (/[\u0621-\u064a]/.test(n.data) && !n.parentElement.closest(own)) out.push(n.data); }
        for (const e of document.querySelectorAll('[title], [placeholder], [aria-label]'))
          for (const a of ['title', 'placeholder', 'aria-label'])
            if (/[\u0621-\u064a]/.test(e.getAttribute(a) || '') && !e.closest(own)) out.push(e.getAttribute(a));
        return out.filter(x => !/منقح|«فائدة»|متبقي|النهاية|إلى/.test(x)); }"""
    assert p.evaluate(arabic) == []
    side = p.locator("#side").bounding_box()
    assert side["x"] == 0
    drag_edge("#grip", 60, 0)
    assert abs(p.locator("#side").bounding_box()["width"] - side["width"] - 60) <= 6
    p.dblclick("#grip")
    for width, height in ((1024, 700), (700, 900), (1366, 768)):
        p.set_viewport_size({"width": width, "height": height})
        p.wait_for_function("wave.width === wave.clientWidth && map.width === map.clientWidth")
        assert p.evaluate("document.documentElement.scrollWidth") <= width
        deck = p.locator("#deck").bounding_box()
        assert abs(deck["y"] + deck["height"] - height) <= 1  # to the bottom, and no further
    p.evaluate("""() => { S.cur.source = S.cur.proposed_by = 'auto'; S.cur.label = 'سكتة 7 ث';
        S.cur.reason = 'اقتراح آلي: ضحك (ثقة 41%).'; renderHead(); }""")
    assert p.inner_text("#iLabel") == "Pause, 7 s"
    assert p.inner_text("#iReason") == "Automatic: Laughter (confidence 41%)."
    p.evaluate("S.cur.proposed_by = 'ai'; renderHead()")
    assert "ضحك" in p.inner_text("#iReason")
    p.click("#btnHome")
    p.wait_for_selector("table.files")
    assert p.evaluate(arabic) == []
    p.click("#btnLang")
    p.wait_for_function("document.dir === 'rtl' && document.querySelector('table.files')")
    assert "التسجيلات" in p.inner_text("h1")
    assert not errors, errors
    browser.close()
print("Review interactions passed")
