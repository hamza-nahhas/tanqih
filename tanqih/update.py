"""Update the program in place: download the release, put its files over the old ones, restart.

The launcher (start-windows.bat, start-mac.command) takes part.  When the interface exits with RESTART it starts it
again, which also installs new libraries.  If the new version cannot start, the launcher runs the copy of this file
kept in .update/old to bring the old version back:

    python .update/old/tanqih/update.py rollback        (from the program's folder)

So this file must run alone: only the standard library at the top, and package imports inside the functions."""
import hashlib
import io
import json
import os
import re
import shutil
import sys
import time
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RESTART = 75                    # the exit code that asks the launcher to start the interface again
ASSET = "Tanqih.zip"            # what .github/workflows/release.yml attaches to every release
MAX_SIZE = 60_000_000
_checked = {"t": 0.0, "info": None}


def _dir(root=None):
    return (root or ROOT) / ".update"


def _read(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _get(url, timeout, **headers):
    req = urllib.request.Request(url, headers={"User-Agent": "tanqih", **headers})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        data = r.read(MAX_SIZE + 1)
    if len(data) > MAX_SIZE:
        raise ValueError("ملف التحديث أكبر من المتوقع")
    return data


# ---------- is there a newer one? ----------

def _key(v):
    return [int(x) if x.isdigit() else 0 for x in v.split(".")]


def _latest():
    from . import __version__
    from .config import REPO
    info = {"newer": False, "current": __version__}
    try:
        # TANQIH_RELEASE_URL: another address for the tests
        url = os.environ.get("TANQIH_RELEASE_URL") or f"https://api.github.com/repos/{REPO}/releases/latest"
        rel = json.loads(_get(url, 5, Accept="application/vnd.github+json"))
        latest = str(rel.get("tag_name", "")).lstrip("vV")
        info.update(latest=latest, url=rel.get("html_url"), notes=(rel.get("body") or "")[:1500],
                    newer=bool(latest) and _key(latest) > _key(__version__))
        for a in rel.get("assets") or []:
            digest = str(a.get("digest") or "")
            if a.get("name") == ASSET and digest.startswith("sha256:"):
                info["asset"] = {"url": a["browser_download_url"], "sha256": digest[7:]}
    except Exception:  # noqa: BLE001  (offline, rate-limited, no release yet)
        pass
    return info


def info():
    """The newest release on GitHub, checked at most every six hours. Sends nothing but the request.
    can: this copy can update itself.  failed: the version whose update was just undone (told once)."""
    from .config import settings
    out = {"newer": False}
    if settings().get("check_updates", True):
        if _checked["info"] is None or time.time() - _checked["t"] >= 6 * 3600:
            _checked.update(t=time.time(), info=_latest())
        out = dict(_checked["info"])
        out["can"] = bool(out["newer"] and out.pop("asset", None) and can_update())
    failed = _read(_dir() / "failed.json")
    if failed:
        (_dir() / "failed.json").unlink(missing_ok=True)
        out["failed"] = failed.get("to")
    return out


def can_update():
    """Only when a launcher will start it again, and never over a git checkout."""
    return os.environ.get("TANQIH_LAUNCHER") == "1" and not (ROOT / ".git").exists()


# ---------- replace the files ----------

def _files(top):
    return [p.relative_to(top) for p in sorted(top.rglob("*")) if p.is_file() and "__pycache__" not in p.parts]


def unpack(data, dest, version):
    """The files of a release ZIP, without its top folder, into dest."""
    try:
        z = zipfile.ZipFile(io.BytesIO(data))
        for i in z.infolist():
            rel = i.filename.partition("/")[2]
            if i.is_dir() or not rel:
                continue
            if "\\" in rel or ":" in rel or ".." in rel.split("/") or rel.startswith("/"):
                raise ValueError(rel)
            p = dest / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(z.read(i))
            if (i.external_attr >> 16) & 0o111:
                p.chmod(0o755)           # start-mac.command must stay executable
        found = re.search(r'__version__ = "([^"]+)"', (dest / "tanqih" / "__init__.py").read_text(encoding="utf-8"))
        whole = all((dest / n).is_file() for n in ("pyproject.toml", "uv.lock", "tanqih/update.py", "tanqih/server.py",
                                                   "start-windows.bat", "start-mac.command"))
    except (zipfile.BadZipFile, ValueError, OSError) as e:
        raise ValueError("ملف التحديث تالف") from e
    if not whole or not found or found[1] != version:
        raise ValueError("ملف التحديث تالف")


def _replace(src, dest):
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(dest.name + ".new")
    shutil.copy(src, tmp)                # a new file each time: the running launcher keeps reading the old one
    for n in range(20):
        try:
            return os.replace(tmp, dest)
        except PermissionError:          # Windows: an antivirus or a sync program has it open for a moment
            if n == 19:
                tmp.unlink(missing_ok=True)
                raise
            time.sleep(0.25)


def place(src, root):
    """Make root's program files those in src. Anything else in root stays, except old files in tanqih/."""
    new = _files(src)
    for rel in new:
        _replace(src / rel, root / rel)
    for rel in _files(root / "tanqih"):
        if Path("tanqih") / rel not in new:
            (root / "tanqih" / rel).unlink(missing_ok=True)
    for d in (root / "tanqih").rglob("__pycache__"):
        shutil.rmtree(d, ignore_errors=True)


def swap(data, version, root=None, **note):
    """Unpack the release, keep a copy of what it replaces, and put it in place."""
    root = root or ROOT
    d = _dir(root)
    new, old = d / "new", d / "old"
    try:
        shutil.rmtree(d, ignore_errors=True)
        new.mkdir(parents=True)
        unpack(data, new, version)
        for rel in {*_files(new), *(Path("tanqih") / r for r in _files(root / "tanqih"))}:
            if (root / rel).is_file():
                (old / rel).parent.mkdir(parents=True, exist_ok=True)
                shutil.copy(root / rel, old / rel)
        (d / "pending.json").write_text(json.dumps({"to": version, **note}), encoding="utf-8")
        try:
            place(new, root)
        except OSError:
            try:
                place(old, root)
            except OSError as e:         # keep .update: the launcher tries once more if the program cannot start
                raise RuntimeError(f"تعذّر تبديل ملفات البرنامج: {e}") from e
            raise
    except OSError as e:
        shutil.rmtree(d, ignore_errors=True)
        raise RuntimeError(f"تعذّر تبديل ملفات البرنامج: {e}") from e
    except ValueError:
        shutil.rmtree(d, ignore_errors=True)
        raise
    shutil.rmtree(new, ignore_errors=True)


def install(port):
    """Download the newest release and put it in place. The caller then exits with RESTART."""
    if not can_update():
        raise RuntimeError("هذه النسخة لا تحدّث نفسها")
    rel = _latest()
    if not rel["newer"] or "asset" not in rel:
        raise RuntimeError("تعذّر الوصول إلى التحديث. تحقق من الإنترنت ثم أعد المحاولة.")
    try:
        data = _get(rel["asset"]["url"], 30)
    except OSError as e:
        raise RuntimeError("انقطع تنزيل التحديث. تحقق من الإنترنت ثم أعد المحاولة.") from e
    if hashlib.sha256(data).hexdigest() != rel["asset"]["sha256"]:
        raise ValueError("ملف التحديث تالف")
    swap(data, rel["latest"], port=port)
    return rel["latest"]


# ---------- the start after an update ----------

def pending():
    """The update this start belongs to, or None. A page may be waiting for it on its old port."""
    return _read(_dir() / "pending.json")


def started():
    """The new version runs: the old one is no longer needed."""
    (_dir() / "pending.json").unlink(missing_ok=True)
    shutil.rmtree(_dir() / "old", ignore_errors=True)


def rollback(root):
    d = _dir(root)
    note = _read(d / "pending.json") or {}
    place(d / "old", root)
    (d / "failed.json").write_text(json.dumps(note), encoding="utf-8")
    # the restarted old version still finds the port in resume.json; pending.json would call for another rollback
    (d / "resume.json").write_text(json.dumps(note), encoding="utf-8")
    (d / "pending.json").unlink(missing_ok=True)


def resume():
    """The port a page is waiting on, after an update or after its undoing."""
    note = pending() or _read(_dir() / "resume.json") or {}
    (_dir() / "resume.json").unlink(missing_ok=True)
    return note.get("port")


if __name__ == "__main__" and sys.argv[1:] == ["rollback"]:
    rollback(Path.cwd())
