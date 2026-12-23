"""Updating in place: what is replaced, what stays, and that nothing half-done is left."""
import hashlib
import io
import os
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

from tanqih import update

FILES = {
    "pyproject.toml": "new", "uv.lock": "new", "start-windows.bat": "new", "start-mac.command": "#!/bin/bash\n",
    "tanqih/__init__.py": '__version__ = "9.0.0"\n', "tanqih/update.py": "new", "tanqih/server.py": "new",
    "tanqih/ui/added.js": "new",
}


def release(files=FILES, top="Tanqih/"):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for name, text in files.items():
            i = zipfile.ZipInfo(top + name)
            i.external_attr = (0o100755 if name.endswith(".command") else 0o100644) << 16
            z.writestr(i, text)
    return buf.getvalue()


class Update(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for name, text in {"tanqih/__init__.py": '__version__ = "1.0.0"\n', "tanqih/gone.py": "old",
                           "tanqih/server.py": "old", "start-mac.command": "old", "my notes.txt": "mine",
                           ".venv/lib.txt": "lib"}.items():
            (self.root / name).parent.mkdir(parents=True, exist_ok=True)
            (self.root / name).write_text(text, encoding="utf-8")
        self.before = self.tree()

    def tree(self):
        return {p.relative_to(self.root).as_posix(): p.read_text(encoding="utf-8")
                for p in self.root.rglob("*") if p.is_file() and ".update" not in p.parts}

    def test_new_files_in_and_everything_else_stays(self):
        update.swap(release(), "9.0.0", self.root, port=8642)
        now = self.tree()
        self.assertEqual({k: now[k] for k in FILES}, FILES)
        self.assertNotIn("tanqih/gone.py", now)
        self.assertEqual((now["my notes.txt"], now[".venv/lib.txt"]), ("mine", "lib"))
        if os.name != "nt":
            self.assertTrue(os.access(self.root / "start-mac.command", os.X_OK))

    def test_rollback_brings_the_old_version_back(self):
        update.swap(release(), "9.0.0", self.root, port=8700)
        update.rollback(self.root)
        now = self.tree()
        self.assertEqual({k: now[k] for k in self.before}, self.before)
        self.assertNotIn("tanqih/ui/added.js", now)
        with mock.patch.object(update, "ROOT", self.root):
            self.assertIsNone(update.pending())
            self.assertEqual(update.resume(), 8700)
            self.assertIsNone(update.resume())

    def test_a_bad_file_changes_nothing(self):
        part = {k: v for k, v in FILES.items() if k != "uv.lock"}
        bad = [b"not a zip", release()[:200], release(part), release({**FILES, "../out.txt": "x"}),
               release({**FILES, "tanqih/__init__.py": '__version__ = "8.0.0"'})]
        for data in bad:
            with self.assertRaises(ValueError):
                update.swap(data, "9.0.0", self.root)
            self.assertEqual(self.tree(), self.before)
            self.assertFalse((self.root / ".update").exists())

    def test_a_failure_in_the_middle_is_undone(self):
        real, calls = update._replace, []

        def failing(src, dest):
            calls.append(dest)
            if len(calls) == 4:
                raise PermissionError("in use")
            real(src, dest)
        with mock.patch.object(update, "_replace", failing), self.assertRaises(RuntimeError):
            update.swap(release(), "9.0.0", self.root)
        now = self.tree()
        self.assertEqual({k: now[k] for k in self.before}, self.before)

    def test_install_checks_the_digest(self):
        rel = {"newer": True, "latest": "9.0.0", "asset": {"url": "x", "sha256": "0" * 64}}
        with mock.patch.object(update, "ROOT", self.root), mock.patch.dict(os.environ, TANQIH_LAUNCHER="1"), \
                mock.patch.object(update, "_latest", lambda: rel), \
                mock.patch.object(update, "_get", lambda *a, **k: release()):
            with self.assertRaises(ValueError):
                update.install(1)
            self.assertEqual(self.tree(), self.before)
            rel["asset"]["sha256"] = hashlib.sha256(release()).hexdigest()
            self.assertEqual(update.install(1), "9.0.0")

    def test_a_git_checkout_does_not_update_itself(self):
        with mock.patch.object(update, "ROOT", self.root), mock.patch.dict(os.environ, TANQIH_LAUNCHER="1"):
            self.assertTrue(update.can_update())
            (self.root / ".git").mkdir()
            self.assertFalse(update.can_update())


if __name__ == "__main__":
    unittest.main()
