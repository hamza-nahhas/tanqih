"""Long jobs, run as a separate process by the server (or by hand).

    python -m tanqih.worker prepare <file> [--full] [--no-transcribe]
    python -m tanqih.worker transcribe <file> <from> <to>
    python -m tanqih.worker assist <file> <sonnet|opus|astra|hydrogen> [id,id,...]
    python -m tanqih.worker render <file>
    python -m tanqih.worker package <job.json>      (written by the server: export or import a review package)

Prints "PROGRESS <0-100|-> <message>" lines that the server shows in the interface."""
import sys
from pathlib import Path

from .items import auto_propose, load_state, merge_list, needed_windows, review_version, save_state, state_guard, suggest
from .media import analyse, ensure_wav, frame_db
from .transcribe import add_transcript

_last = [0.0]
for _s in (sys.stdout, sys.stderr):      # Arabic messages on a console that is not UTF-8
    try:
        _s.reconfigure(encoding="utf-8")
    except (AttributeError, ValueError):
        pass


def progress(pct, msg):
    if pct is None:
        pct = _last[0]
    _last[0] = pct
    print(f"PROGRESS {pct:.0f} {msg}", flush=True)


def find_events(media):
    from .config import settings
    if not settings().get("detect_events", True):
        return None
    from .events import scan
    try:
        return scan(media, progress, 15, 35)
    except Exception as e:  # noqa: BLE001  (no internet for the first download, ...)
        print(f"INFO sound-event model unavailable: {e}", flush=True)
        return None


def prepare(media, full=False, transcribe=True):
    ensure_wav(media, progress)
    an = analyse(media, progress)
    progress(13, "بناء البنود من قائمة الأوقات")
    db = frame_db(media)
    with state_guard(media):
        st = load_state(media)
        merge_list(st, an)
        auto_propose(st, an, db)
        save_state(media, st)
    events = find_events(media)
    with state_guard(media):
        st = load_state(media)
        merge_list(st, an)
        auto_propose(st, an, db)
        suggest(st, an, db, events=events)
        save_state(media, st)
    tr = None
    if full:
        tr = add_transcript(media, [[0, an["duration"]]], an["duration"], progress, pct0=35)
    elif transcribe:
        tr = add_transcript(media, needed_windows(st), an["duration"], progress, pct0=35)
    if tr and tr["words"]:
        with state_guard(media):
            st = load_state(media)  # re-read: the interface may have saved meanwhile
            auto_propose(st, an, db, tr["words"])
            suggest(st, an, db, tr["words"], events)
            save_state(media, st)
    progress(100, "اكتمل التجهيز")


def main(argv=None):
    a = argv or sys.argv[1:]
    kind, media = a[0], Path(a[1])
    if kind == "prepare":
        prepare(media, full="--full" in a, transcribe="--no-transcribe" not in a)
    elif kind == "transcribe":
        an = analyse(media, progress)
        t0, t1 = float(a[2]), float(a[3])
        add_transcript(media, [[max(0, t0), min(an["duration"], t1)]], an["duration"], progress, pct0=3)
        progress(100, "اكتمل التفريغ")
    elif kind == "assist":
        from .autoassist import AssistantError, run
        try:
            run(media, progress, a[2], set(a[3].split(",")) if len(a) > 3 else None)
        except AssistantError as e:
            raise SystemExit(str(e)) from None
    elif kind == "render":
        from .render import render
        st = load_state(media)
        version = review_version(st["items"])
        if len(a) > 2 and a[2] and a[2] != version:
            raise SystemExit("تغيّرت القرارات بعد الفحص. أعد فحص الوصلات قبل التصدير.")
        res = render(media, st, progress)
        res["review"] = version
        with state_guard(media):
            st = load_state(media)  # the reviewer may have saved while rendering
            st.setdefault("renders", []).append(res)
            save_state(media, st)
        print("RESULT " + res["file"], flush=True)
        progress(100, f"تم التصدير: {Path(res['file']).name}")
    elif kind == "package":
        import json
        from .share import PackageError, export, import_package
        job = json.loads(media.read_text(encoding="utf-8"))
        try:
            if job["do"] == "export":
                res = {"file": str(export(job["files"], job["audio"], job["name"], progress))}
            else:
                from .config import file_id
                res = import_package(job["path"], job["dest"], job["prefer"], progress)
                for recording in res["files"]:
                    if recording.get("file"):
                        recording["id"] = file_id(recording["file"])
        except (PackageError, OSError) as e:
            raise SystemExit(str(e)) from None
        print("RESULT " + json.dumps(res, ensure_ascii=False), flush=True)
    else:
        raise SystemExit("unknown job " + kind)


if __name__ == "__main__":
    main()
