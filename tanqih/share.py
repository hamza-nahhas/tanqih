"""Review packages: hand recordings to other reviewers without transcribing or asking an assistant again.

A package is a ZIP laid out like a folder of recordings, so unpacking it by hand works too:

    tanqih-package.json              what is inside: name, size and SHA-256 of each recording
    <recording>                      only in a package with audio
    .tanqih/<recording>/state.json, analysis.json, transcript.json, events.json, frame_db.npy

The same kind of package brings the decisions back. Import finds each recording by its content, not
by its name, and merges item by item. For that, share.json in the working folder remembers what was
last taken from whom:

    {"who": <id of this copy>, "seen": {item id: [signature, who]}, "at": {who: time of their package}}
"""
import hashlib
import io
import json
import re
import shutil
import time
import uuid
import zipfile
import zlib
from pathlib import Path

import numpy as np

from . import __version__
from .config import (AUDIO_EXT, WORK_DIRNAME, add_folder, library, load_json, media_files, output_dir, save_json,
                     work_dir)
from .items import kind_of, load_state, save_state, state_guard, subtract
from .media import ensure_wav
from .transcribe import load_transcript, transcript_path
from .util import fmt

MANIFEST = "tanqih-package.json"
FORMAT = 1
CHUNK = 1 << 20
MAX_WORK_FILE = 500 << 20       # a working file larger than this is not one of ours
LIST = "#list"                  # the list of times is merged like an item, under this key
STATUSES = {"proposed", "pending", "approved", "kept"}


class PackageError(Exception):
    pass


# ---------- small helpers ----------

def _hash(path, tick=lambda n: None, out=None):
    """SHA-256 of a file; also copies it to `out` when given."""
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(CHUNK):
            h.update(chunk)
            if out:
                out.write(chunk)
            tick(len(chunk))
    return h.hexdigest()


def _safe(name):
    return re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", str(name)).strip(" .")


def _free(path):
    """`path`, or the first «name (2).ext» that does not exist: nothing is ever overwritten."""
    p, k = path, 2
    while p.exists():
        p = path.with_name(f"{path.stem} ({k}){path.suffix}")
        k += 1
    return p


def _record(media):
    rec = load_json(work_dir(media) / "share.json", {}) or {}
    rec.setdefault("who", uuid.uuid4().hex[:12])
    rec.setdefault("seen", {})
    rec.setdefault("at", {})
    return rec


def _short(*values):
    return hashlib.sha1(json.dumps(values, ensure_ascii=False).encode("utf-8")).hexdigest()[:12]


def signature(it):
    """What a reviewer can change in an item. (The browser writes 5.0 as 5, hence the float.)"""
    return _short(it["status"], float(round(it["start"], 2)), float(round(it["end"], 2)), kind_of(it),
                  it.get("category") or "", it.get("label") or "", it.get("note") or "")


def _list_signature(lst):
    return _short((lst.get("text") or "").strip(), bool(lst.get("remaining")), lst.get("two_part") or "ms",
                  sorted((lst.get("kinds") or {}).items()))


def _touched(it):
    return bool(it["status"] in ("approved", "kept") or it.get("edited") or it.get("note")
                or it.get("source") == "manual")


# ---------- export ----------

def export(files, audio=True, name="", progress=lambda pct, msg: None):
    """Write one package for `files` in their output folder; returns its path."""
    files = [Path(f) for f in files]
    if not files:
        raise PackageError("لم تختر أي ملف")
    if len({f.name.lower() for f in files}) < len(files):
        raise PackageError("في الاختيار ملفان بالاسم نفسه")
    for f in files:
        if not (work_dir(f) / "analysis.json").exists() or not (work_dir(f) / "state.json").exists():
            raise PackageError(f"«{f.name}» لم يُجهّز بعد. جهّزه أولًا ثم شاركه.")
    folder = output_dir(files[0])
    for old in folder.glob("*.zip.part"):       # left by a cancelled export
        old.unlink(missing_ok=True)
    base = files[0].stem if len(files) == 1 else files[0].parent.name
    title = _safe(name) or _safe(f"{base} - للمراجعة {'مع الصوت' if audio else 'دون الصوت'}")
    dst = _free(folder / f"{title}.zip")
    tmp = dst.with_name(dst.name + ".part")
    total, done = sum(f.stat().st_size for f in files) or 1, 0

    def tick(n):
        nonlocal done
        done += n
        progress(min(99, 99 * done / total), msg)

    entries = []
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
        for f in files:
            msg = f"{'إضافة' if audio else 'قراءة'} {f.name}"
            d = work_dir(f)
            if audio:
                info = zipfile.ZipInfo.from_file(f, f.name, strict_timestamps=False)
                info.compress_type = zipfile.ZIP_STORED         # recordings are compressed already
                with z.open(info, "w", force_zip64=True) as out:
                    sha = _hash(f, tick, out)
            else:
                sha = _hash(f, tick)
            with state_guard(f):
                st, rec = load_state(f), _record(f)
                save_json(d / "share.json", rec)
            st.pop("file", None)          # paths of this computer
            st.pop("renders", None)
            inner = f"{WORK_DIRNAME}/{f.name}/"
            z.writestr(inner + "state.json", json.dumps(st, ensure_ascii=False))
            for extra in ("analysis.json", "transcript.json", "events.json", "frame_db.npy"):
                if (d / extra).exists():
                    z.write(d / extra, inner + extra)
            entries.append({"name": f.name, "size": f.stat().st_size, "sha256": sha, "who": rec["who"],
                            "at": time.time(), "base": {k: v[0] for k, v in rec["seen"].items()}})
        z.writestr(MANIFEST, json.dumps({"app": "tanqih", "format": FORMAT, "version": __version__,
                                         "audio": bool(audio), "files": entries}, ensure_ascii=False, indent=1))
    tmp.replace(dst)
    progress(100, "اكتملت الحزمة")
    return dst


# ---------- merge ----------

def merge_states(local, inc, base, rec, who, at, prefer=False):
    """Merge a package's state into the one here. An item changed on one side only takes that change.
    Changed on both sides, the decision here stays (or the package's, with `prefer`) and is reported.
    `base`: what the sender had last taken from others; `rec`: this copy's share.json, updated here."""
    seen, older = rec["seen"], at < rec["at"].get(who, 0)
    rep = {"new": 0, "taken": 0, "removed": 0, "conflicts": []}

    def pick(key, sl, si, tl, ti):
        last, last_who = seen.get(key) or (None, None)
        if sl == si:
            return "same"
        if si in (base.get(key), last):
            return "keep"                               # nothing new from them
        if sl == base.get(key):
            return "take"                               # not changed here since they got it
        if sl == last and last_who == who:
            return "keep" if older else "take"          # not changed here since their last package
        if not ti:
            return "keep"
        if not tl:
            return "take"
        return "conflict"

    here = {i["id"]: i for i in local["items"]}
    out, there = [], set()
    for it in inc["items"]:
        key, si = it["id"], signature(it)
        there.add(key)
        mine = here.get(key)
        if mine is None:
            if si in (base.get(key), (seen.get(key) or [None])[0]):
                continue                                # deleted here since
            out.append(it)
            seen[key] = [si, who]
            rep["new"] += 1
            continue
        act = pick(key, signature(mine), si, _touched(mine), _touched(it))
        if act == "conflict":
            rep["conflicts"].append({"id": key, "label": it.get("label") or it.get("category") or "",
                                     "mine": _describe(mine), "theirs": _describe(it)})
            act = "take" if prefer else "keep"
        if act != "keep":
            seen[key] = [si, who]
        if act == "take":
            rep["taken"] += 1
            it["merged_at"] = time.time()               # an open page must not save its older copy over it
        out.append(it if act == "take" else mine)
    for key, mine in here.items():
        if key in there:
            continue
        last = seen.get(key) or (None, None)
        sl = signature(mine)
        if mine.get("source") == "manual" and (sl == base.get(key) or (last == [sl, who] and not older)):
            rep["removed"] += 1                         # they had it and deleted it
            continue
        out.append(mine)

    ll, li = local.get("list") or {}, inc.get("list") or {}
    si = _list_signature(li)
    act = pick(LIST, _list_signature(ll), si, bool((ll.get("text") or "").strip()), bool((li.get("text") or "").strip()))
    if act == "conflict":
        act = "take" if prefer else "keep"
    if act != "keep":
        seen[LIST] = [si, who]
    if act == "take":
        local["list"] = li
    rec["at"][who] = max(at, rec["at"].get(who, 0))
    local["items"] = sorted(out, key=lambda i: i["start"])
    return rep


def _describe(it):
    k = kind_of(it)
    s = {"approved": "يُقص", "kept": "لا يُقص" if k == "cut" else "حُددت"}.get(it["status"], "لم يُحسم")
    return f"{s} {fmt(it['start'], True)} – {fmt(it['end'], True)}"


def merge_transcripts(mine, theirs):
    """Add the ranges that are transcribed only in the package."""
    parts = [p for w in theirs["windows"] for p in subtract(w, mine["windows"])]
    if not parts:
        return False

    def inside(x):
        return any(a <= (x["s"] + x["e"]) / 2 <= b for a, b in parts)
    for k in ("words", "segments"):
        mine[k] = sorted(mine[k] + [x for x in theirs[k] if inside(x)], key=lambda x: x["s"])
    mine["windows"] = sorted(mine["windows"] + parts)
    return True


# ---------- import ----------

def _read(z, entry):
    """A JSON file of the package, or None."""
    try:
        info = z.getinfo(entry)
    except KeyError:
        return None
    if info.file_size > MAX_WORK_FILE:
        raise PackageError("في الحزمة ملف غير متوقع الحجم")
    return json.loads(z.read(info).decode("utf-8"))


def _pair(x):
    return isinstance(x, list) and len(x) == 2 and all(isinstance(v, (int, float)) for v in x)


def _work(z, name):
    """The working files of one recording, checked before anything is written."""
    inner = f"{WORK_DIRNAME}/{name}/"
    st, an = _read(z, inner + "state.json"), _read(z, inner + "analysis.json")
    tr, ev = _read(z, inner + "transcript.json"), _read(z, inner + "events.json")
    ok = (isinstance(st, dict) and isinstance(an, dict) and isinstance(an.get("pauses"), list)
          and isinstance(an.get("duration"), (int, float)) and isinstance(st.get("items"), list)
          and all(isinstance(i, dict) and isinstance(i.get("id"), str) and i.get("status") in STATUSES
                  and _pair([i.get("start"), i.get("end")]) and _pair(i.get("approx")) and _pair(i.get("window"))
                  for i in st["items"]))
    if not ok or (tr is not None and not all(isinstance(tr.get(k), list) for k in ("windows", "words", "segments"))):
        raise PackageError(f"ملفات العمل في الحزمة ناقصة أو تالفة: {name}")
    db = None
    if inner + "frame_db.npy" in z.namelist():
        db = np.load(io.BytesIO(z.read(inner + "frame_db.npy")))
    return st, an, tr, ev, db


def _find(entry, folders):
    """The same recording on this computer, whatever its name: (path or None, a different file has its name)."""
    found, namesake = [], False
    for folder in folders:
        for p in media_files(folder):
            if p.stat().st_size == entry["size"] and _hash(p) == entry["sha256"]:
                found.append(p)
            elif p.name == entry["name"]:
                namesake = True
    found.sort(key=lambda p: not (p.parent / WORK_DIRNAME / p.name / "state.json").exists())
    return (found[0] if found else None), namesake


def _extract(z, entry, dest, tick):
    name = _safe(entry["name"])
    if Path(name).suffix.lower() not in AUDIO_EXT:
        raise PackageError(f"ملف غير متوقع في الحزمة: {name}")
    dest.mkdir(parents=True, exist_ok=True)
    dst = _free(dest / name)
    tmp = dst.with_name(dst.name + ".part")
    h = hashlib.sha256()
    try:
        with z.open(entry["name"]) as src, open(tmp, "wb") as out:
            while chunk := src.read(CHUNK):
                h.update(chunk)
                out.write(chunk)
                tick(len(chunk))
        if h.hexdigest() != entry["sha256"]:
            raise PackageError(f"التسجيل في الحزمة تالف: {name}")
        tmp.replace(dst)
    finally:
        tmp.unlink(missing_ok=True)
    return dst


def _store(media, entry, work, prefer):
    """Write one recording's working files, or merge them into what is here."""
    st, an, tr, ev, db = work
    d = work_dir(media)
    if not (d / "analysis.json").exists() or not (d / "frame_db.npy").exists():
        if db is not None:
            np.save(d / "frame_db.npy", db)
        save_json(d / "analysis.json", an)
    if ev is not None and not (d / "events.json").exists():
        save_json(d / "events.json", ev)
    if tr is not None:
        mine = load_transcript(media)
        if merge_transcripts(mine, tr):
            save_json(transcript_path(media), mine)
    with state_guard(media):
        local, rec = load_state(media), _record(media)
        if (d / "state.json").exists():
            (d / "backups").mkdir(exist_ok=True)
            shutil.copy(d / "state.json", d / "backups" / f"state-{time.strftime('%Y%m%d-%H%M%S')}.json")
        if local["items"]:
            rep = merge_states(local, st, entry.get("base") or {}, rec, entry["who"], entry["at"], prefer)
        else:
            rep = {"new": len(st["items"]), "taken": 0, "removed": 0, "conflicts": []}
            local = {**st, "renders": local.get("renders", [])}
            rec["seen"] = {i["id"]: [signature(i), entry["who"]] for i in st["items"]}
            rec["seen"][LIST] = [_list_signature(st.get("list") or {}), entry["who"]]
            rec["at"][entry["who"]] = entry["at"]
            rep["fresh"] = True
        local["file"] = str(media)
        save_state(media, local)
        save_json(d / "share.json", rec)
    return rep


def _import_all(z, path, dest, prefer, progress):
    man = _read(z, MANIFEST)
    if not isinstance(man, dict) or man.get("app") != "tanqih":
        raise PackageError("هذا الملف ليس حزمة مراجعة من «تنقيح»: " + path.name)
    if man.get("format", 0) > FORMAT:
        raise PackageError("الحزمة من إصدار أحدث من البرنامج. حدّث البرنامج ثم استوردها.")
    if not all(isinstance(e, dict) and {"name", "size", "sha256", "who", "at"} <= set(e) for e in man.get("files") or [None]):
        raise PackageError("الحزمة تالفة: " + path.name)
    folders = list(dict.fromkeys([*library(), str(dest.resolve()), str(path.parent.resolve())]))
    inside = set(z.namelist())
    total, done, results = sum(e["size"] for e in man["files"]) or 1, 0, []

    def tick(n):
        nonlocal done
        done += n
        progress(min(80, 80 * done / total), f"نسخ {entry['name']}")

    for entry in man["files"]:
        progress(min(80, 80 * done / total), f"البحث عن {entry['name']}")
        res = {"name": entry["name"]}
        results.append(res)
        work = _work(z, entry["name"])
        media, namesake = _find(entry, folders)
        if media is None and entry["name"] in inside:
            media = _extract(z, entry, dest, tick)
        if media is None:
            res["missing"] = "different" if namesake else "absent"
            continue
        res.update(_store(media, entry, work, prefer), file=str(media))
        add_folder(media.parent)
    return results


def import_package(path, dest="", prefer=False, progress=lambda pct, msg: None):
    """Import a package. Recordings already on this computer are used where they are; the others are
    unpacked into `dest` (default: a folder named after the package, next to it)."""
    path = Path(path)
    dest = Path(dest) if dest else path.parent / (_safe(path.stem) or "حزمة")
    try:
        with zipfile.ZipFile(path) as z:
            results = _import_all(z, path, dest, prefer, progress)
    except (zipfile.BadZipFile, zlib.error, EOFError, UnicodeDecodeError, json.JSONDecodeError) as e:
        raise PackageError("الحزمة تالفة، أو لم يكتمل تنزيلها: " + path.name) from e
    ready = [r for r in results if "file" in r]
    for k, r in enumerate(ready):               # so that the first click on an item plays at once
        progress(80 + 19 * k / len(ready), f"استخراج الصوت من {r['name']}")
        try:
            ensure_wav(r["file"])
        except SystemExit as e:
            r["warning"] = str(e).splitlines()[0]
    progress(100, "اكتمل الاستيراد")
    return {"files": results}
