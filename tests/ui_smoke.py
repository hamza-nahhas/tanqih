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
pending = []
errors = []


def clip_bytes(length):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as out:
        out.setparams((1, 2, 8000, 0, "NONE", ""))
        out.writeframes(samples * int(length))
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
        if a == 130 and "delay" in fail:
            pending.append(r)
            return
        return r.fulfill(body=clip_bytes(b - a), content_type="audio/wav")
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

    p.click('[data-a="review"]')
    p.wait_for_function("S.clip && S.cur.id === '1'")
    p.click("#list li:nth-child(2)")
    p.keyboard.press("Space")
    assert p.evaluate("audio.playing")
    p.keyboard.press("Space")
    p.keyboard.press("ArrowDown")
    p.wait_for_function("S.clip && S.cur.id === '2'")
    p.keyboard.press("ArrowUp")
    p.wait_for_function("S.clip && S.cur.id === '1'")
    p.click("#bOpts")
    p.check("#skipCuts")
    p.click("#bOpts")
    p.keyboard.press("Space")
    assert p.evaluate("audio.list") == [[14, 15], [17, 24], [25, 64]]
    p.keyboard.press("Space")
    p.keyboard.press("l")
    assert p.evaluate("audio.playing && audio.fixed")
    p.keyboard.press("l")
    p.keyboard.press("Space")
    p.click("#bSeam")
    assert p.evaluate("audio.list") == [[13, 15], [17, 19], [23, 24], [25, 28]]
    p.keyboard.press("Space")
    # Enter must activate the focused control. Holding Enter must make only one decision.
    p.focus("#dKeep")
    p.keyboard.press("Enter")
    p.wait_for_function("S.clip && S.cur.id === '3'")
    assert p.evaluate("S.items[1].status") == "kept"
    p.keyboard.press("Control+z")
    p.wait_for_function("S.clip && S.cur.id === '1'")
    p.keyboard.down("Enter")
    p.wait_for_function("S.clip && S.cur.id === '3'")
    p.keyboard.down("Enter")
    p.keyboard.up("Enter")
    assert p.evaluate("S.items[3].status") == "proposed"
    p.fill("#tStart", "0:45.1")
    p.press("#tStart", "Enter")
    assert p.evaluate("S.cur.start") == 45.1
    # A failed save blocks both export and leaving the recording.
    fail.add("/api/save/a")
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
    p.fill("#queueSearch", "سعال")
    p.wait_for_function("S.clip && S.cur.id === '2'")
    p.fill("#queueSearch", "")
    p.keyboard.press("Escape")
    # A late response for A cannot replace B's audio.
    fail.add("delay")
    p.click("#tabs [data-k=benefit]")
    p.wait_for_function("S.cur.id === '5' && !S.clip")
    p.keyboard.press("Enter")
    assert p.evaluate("S.cur.status") == "pending"
    p.click("#tabs [data-k=cut]")
    p.wait_for_function("S.clip && S.cur.id === '3'")
    assert pending
    pending.pop().fulfill(body=clip_bytes(65), content_type="audio/wav")
    fail.clear()
    p.wait_for_function("requests.size === 0")
    assert p.evaluate("S.clip.from") == 26
    p.click("#tabs [data-k=benefit]")
    p.wait_for_function("S.clip && S.cur.id === '5'")
    assert not p.is_visible("#bSeam")
    assert not p.locator(".w.incut").count()
    p.click("#btnAdd")
    p.click("#aCancel")
    p.click("#tabs [data-k=cut]")
    p.wait_for_function("S.clip && S.cur.id === '3'")
    p.click("#btnAdd")
    assert p.input_value("#aCat") != "فائدة" and not p.is_checked("#aApprove")
    p.focus("#aCancel")
    p.keyboard.press("Enter")
    assert p.evaluate("S.items.length") == 6

    p.keyboard.press("k")
    p.wait_for_function("S.clip && S.cur.id === '4'")
    p.keyboard.press("c")
    assert p.evaluate("audio.list") == [[75, 101]]
    p.keyboard.press("Enter")
    p.wait_for_selector("#empty h3")
    assert p.evaluate("S.cur") is None
    p.keyboard.press("Control+z")
    p.wait_for_function("S.clip && S.cur.id === '4'")
    p.click("#btnHome")
    p.click("#resume")
    p.wait_for_function("S.clip && S.cur.id === '4'")
    p.click("#bOpts")
    p.check("#autoSeam")
    p.select_option("#context", "2")
    p.click("#bOpts")
    p.click("#list li:nth-child(5)")
    p.wait_for_function("audio.playing && audio.fixed")
    assert p.evaluate("audio.list") == [[73, 75], [101, 103]]
    p.keyboard.press("Space")
    p.click("#toggleSide")
    assert not p.is_visible("#side")
    p.click("#toggleSide")
    p.click("#btnTheme")
    p.set_viewport_size({"width": 1024, "height": 700})
    p.wait_for_function(
        "document.querySelector('#wave').width === document.querySelector('#wave').clientWidth"
    )
    assert p.evaluate(
        "document.querySelector('#editor').scrollWidth <= document.querySelector('#editor').clientWidth"
    )
    p.click("#bOpts")
    assert p.is_visible("#context")
    p.click("#bOpts")
    p.click("#wave", modifiers=["Shift"], position={"x": 200, "y": 80})
    box = p.locator("#wave").bounding_box()
    p.keyboard.down("Shift")
    p.mouse.move(box["x"] + 50, box["y"] + 60)
    p.mouse.down()
    p.mouse.move(box["x"] + 95, box["y"] + 60)
    p.mouse.up()
    p.keyboard.up("Shift")
    p.click("#selCut")
    p.wait_for_function("S.clip && S.cur.source === 'manual'")
    assert p.evaluate("S.cur.status") == "proposed"
    # Dragging the grip drawn outside the start edge moves that edge.
    box = p.locator("#wave").bounding_box()
    before, x = p.evaluate("[S.cur.start, t2x(S.cur.start)]")
    p.mouse.move(box["x"] + x - 6, box["y"] + 60)
    p.mouse.down()
    p.mouse.move(box["x"] + x - 40, box["y"] + 60)
    p.mouse.up()
    assert p.evaluate("S.cur.start") < before
    # A free position has playback but no decision; an item brings the decision back.
    p.evaluate("openFree(120)")
    p.wait_for_function("S.clip && S.cur.free")
    assert p.is_visible("#bNewHere") and p.is_visible("#bPlay")
    assert not p.is_visible("#dApprove") and not p.is_visible("#tStart")
    p.click("#tabs [data-k=benefit]")
    p.click("#list li")
    p.wait_for_function("S.clip && S.cur.id === '5'")
    assert p.is_visible("#dApprove") and not p.is_visible("#bNewHere")
    p.click("#btnRender")
    p.click("#ckExport")
    assert "/api/render/a" in requests
    assert not errors, errors
    browser.close()
print("Review interactions passed")
