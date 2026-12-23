"""The whole update, with the real launcher: a copy of the program updates itself, then gets a version that cannot
start and must go back.  Run from the repository root (it needs uv and a committed tree):

    uv run python tests/update_e2e.py"""
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import zipfile
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

PORT = 8655
served = {}


class Releases(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        body = served[self.path]
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def publish(base, source, version, breaks=False):
    """The release ZIP of the committed tree, with another version number."""
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(source)) as a, zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as b:
        for i in a.infolist():
            data = a.read(i)
            if i.filename == "Tanqih/tanqih/__init__.py":
                data = re.sub(rb'__version__ = "[^"]+"', f'__version__ = "{version}"'.encode(), data)
            if i.filename.startswith("Tanqih/start-"):      # another length: a launcher read on from the middle would fail
                eol = b"\r\n" if i.filename.endswith(".bat") else b"\n"
                head, rest = data.split(eol, 1)
                data = head + eol + (b"rem " if eol == b"\r\n" else b"# ") + b"x" * 777 + eol + rest
            if breaks and i.filename == "Tanqih/tanqih/server.py":
                data = b"raise SystemExit('this version is broken')\n"
            b.writestr(i, data)
    data = out.getvalue()
    served["/zip"] = data
    served["/latest"] = json.dumps({"tag_name": "v" + version, "html_url": base, "assets": [
        {"name": "Tanqih.zip", "browser_download_url": base + "/zip",
         "digest": "sha256:" + hashlib.sha256(data).hexdigest()}]}).encode()


def api(path, body=None):
    req = urllib.request.Request(f"http://127.0.0.1:{PORT}/api/{path}", None if body is None else json.dumps(body).encode(),
                                 {"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read())


def wait(launcher, test, what, seconds=90):
    end = time.time() + seconds
    while time.time() < end and launcher.poll() is None:
        try:
            got = api("ping")
            if test(got):
                return got
        except OSError:
            pass
        time.sleep(0.5)
    raise SystemExit(("timed out: " if launcher.poll() is None else "the launcher stopped: ") + what)


def main():
    source = subprocess.run(["git", "archive", "--format=zip", "--prefix=Tanqih/", "HEAD"], capture_output=True,
                            check=True).stdout
    web = HTTPServer(("127.0.0.1", 0), Releases)
    threading.Thread(target=web.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{web.server_port}"
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        root = Path(tmp) / "Tanqih & co (1)"               # what a second download is called, and worse
        with zipfile.ZipFile(io.BytesIO(source)) as z:
            for i in z.infolist():
                if not i.is_dir():
                    p = root / i.filename.partition("/")[2]
                    p.parent.mkdir(parents=True, exist_ok=True)
                    p.write_bytes(z.read(i))
        conf = Path(tmp) / "conf"
        for d in (conf / "Tanqih", conf / "Library" / "Application Support" / "Tanqih"):
            d.mkdir(parents=True)
            (d / "settings.json").write_text(json.dumps({"port": PORT}), encoding="utf-8")
        env = {k: v for k, v in os.environ.items() if k not in ("VIRTUAL_ENV", "TANQIH_LAUNCHER")}
        env.update(APPDATA=str(conf), XDG_CONFIG_HOME=str(conf), TANQIH_RELEASE_URL=base + "/latest",
                   BROWSER="true", PYTHONUTF8="1")
        if sys.platform == "darwin":
            env.update(UV_CACHE_DIR=subprocess.run(["uv", "cache", "dir"], capture_output=True, text=True).stdout.strip(),
                       UV_PYTHON_INSTALL_DIR=subprocess.run(["uv", "python", "dir"], capture_output=True, text=True).stdout.strip(),
                       HOME=str(conf))
        publish(base, source, "90.0.0")
        log = open(Path(tmp) / "launcher.log", "wb")
        cmd = ["cmd", "/c", r".\start-windows.bat"] if os.name == "nt" else ["bash", "start-mac.command"]
        p = subprocess.Popen(cmd, cwd=root, env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=log)
        try:
            first = wait(p, lambda r: True, "first start")
            print("started", first["version"])
            assert api("update")["can"], "it should offer the update"
            assert api("update", {})["version"] == "90.0.0"
            second = wait(p, lambda r: r["boot"] != first["boot"], "restart")
            assert second["version"] == "90.0.0", second
            print("updated to", second["version"], "on the same port")
            assert not (root / ".update" / "pending.json").exists()

            publish(base, source, "91.0.0", breaks=True)
            api("update", {})
            third = wait(p, lambda r: r["boot"] != second["boot"], "going back")
            assert third["version"] == "90.0.0", third
            assert api("update").get("failed") == "91.0.0"
            print("a broken version was undone")
        except BaseException:
            log.flush()
            print((Path(tmp) / "launcher.log").read_text(encoding="utf-8", errors="replace"))
            raise
        finally:
            if os.name == "nt":
                subprocess.run(["taskkill", "/F", "/T", "/PID", str(p.pid)], capture_output=True)
                time.sleep(1)
            else:
                subprocess.run(["pkill", "-f", "python -m tanqih"])
            log.close()


if __name__ == "__main__":
    main()
