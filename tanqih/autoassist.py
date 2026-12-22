"""Let an assistant installed and signed in on this computer set the edges: no copying and pasting.

Claude runs through Claude Code (`claude`), ChatGPT through Codex (`codex`), Gemini through Google's
Antigravity CLI (`agy`; the older `gemini` program no longer accepts personal accounts). The batches are the ones the interface offers for
copying (assist.export_batches). Each is sent with every tool switched off or denied, so the assistant
only reads the text and answers. Every reply is applied as it arrives; an item the reviewer decided or
edited is never touched."""
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from . import assist
from .config import load_json, work_dir
from .items import load_state, save_state, state_guard
from .media import frame_db
from .transcribe import add_transcript, load_transcript

# key: (program, name in the interface, the program's own name for the model)
MODELS = {"sonnet": ("claude", "Sonnet", "sonnet"),
          "opus": ("claude", "Opus", "opus"),
          "astra": ("chatgpt", "Astra", "gpt-6.3-astra"),
          "hydrogen": ("gemini", "Hydrogen", "gemini-4-hydrogen-high")}
SERVICES = {"claude": "Claude Code", "chatgpt": "Codex", "gemini": "Antigravity CLI"}
_BIN = Path.home() / ".local" / "bin"
PROGRAMS = {"claude": ("claude", [_BIN]),
            "chatgpt": ("codex", [_BIN, Path(os.environ.get("APPDATA") or _BIN) / "npm"]),
            "gemini": ("agy", [_BIN, Path(os.environ.get("LOCALAPPDATA") or _BIN) / "agy" / "bin"])}
PARALLEL = 3
TIMEOUT = 20 * 60      # seconds for one batch
_NO_WINDOW = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
_running = set()
_lock = threading.Lock()


class AssistantError(RuntimeError):
    """The assistant itself cannot work (signed out, usage limit, ...): asking again will not help."""


def find(program):
    """The assistant's program on this computer, or None."""
    exe, folders = PROGRAMS[program]
    found = shutil.which(exe)
    if found:
        return found
    for folder in folders:                     # a launcher may start us without the user's PATH
        for name in (exe + ".exe", exe + ".cmd", exe):
            p = Path(folder) / name
            if p.is_file():
                return str(p)
    return None


def available():
    """The models that can be asked here."""
    here = {program for program in PROGRAMS if find(program)}
    return [key for key, (program, _, _) in MODELS.items() if program in here]


def command(key, folder):
    """The command that reads a message on stdin and answers in JSON, allowed to do nothing else."""
    program, _, model = MODELS[key]
    exe = find(program)
    if not exe:
        raise AssistantError(f"لم أجد أداة {SERVICES[program]} على هذا الجهاز.")
    if program == "claude":
        return [exe, "-p", "--model", model, "--output-format", "json", "--tools", "", "--strict-mcp-config",
                "--setting-sources", "", "--no-session-persistence", "--system-prompt",
                "You help edit a lecture recording. Reply only in the format the message asks for."]
    if program == "chatgpt":
        # What is left cannot read a file, run a command or reach the network, and may not write either.
        off = ("shell_tool", "unified_exec", "view_image", "apps", "plugins", "hooks", "browser_use",
               "computer_use", "image_generation")
        return [exe, "exec", "--model", model, "-c", "model_reasoning_effort=medium", "--json", "--ephemeral",
                "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check", "--sandbox", "read-only",
                "--no-subagents", "-c", "approval_policy=never", "-c", "web_search=disabled",
                *(x for f in off for x in ("--disable", f))]
    # Antigravity's tools cannot be switched off, only denied. These settings hold for this run alone.
    conf = Path(folder) / "settings.json"
    conf.write_text(json.dumps({
        "agentMode": "", "toolPermission": "strict", "useG1Credits": False,
        "permissions": {"allow": [], "deny": [f"{a}(*)" for a in (
            "read_file", "write_file", "command", "read_url", "execute_url", "download_url", "mcp")]},
    }), encoding="utf-8")
    return [exe, "--model", model, "--output-format", "json", "--disable-slash-commands", "--no-server",
            "--settings", str(conf)]


def _forget(conversation):
    """Antigravity keeps every conversation; ours would crowd the user's own list."""
    try:
        subprocess.run([find("gemini"), "conversations", "clean", "--yes", conversation], timeout=30,
                       stdin=subprocess.DEVNULL, capture_output=True, creationflags=_NO_WINDOW)
    except (OSError, TypeError, subprocess.SubprocessError):
        pass


def _kill(p):
    """Stop an assistant and what it started: `codex` is a script that runs another program."""
    if sys.platform == "win32":
        subprocess.run(["taskkill", "/F", "/T", "/PID", str(p.pid)], capture_output=True, creationflags=_NO_WINDOW)
    else:
        p.terminate()


def _read(program, out):
    """The assistant's answer, or what it says went wrong: (text, failed)."""
    if program == "chatgpt":                   # one event per line
        events = [json.loads(line) for line in out.splitlines() if line.startswith("{")]
        failed = [e for e in events if e.get("type") == "turn.failed"]
        if failed:
            return str((failed[-1].get("error") or {}).get("message") or ""), True
        said = [e["item"].get("text") or "" for e in events
                if e.get("type") == "item.completed" and e["item"].get("type") == "agent_message"]
        return (said[-1], False) if said else ("", True)
    res = json.loads(out)
    if program == "claude":
        return str(res.get("result") or ""), bool(res.get("is_error"))
    if res.get("conversation_id"):
        _forget(str(res["conversation_id"]))
    bad = res.get("status") != "SUCCESS"
    return str(res.get("error" if bad else "response") or ""), bad


def ask(key, text):
    program, name, _ = MODELS[key]
    with tempfile.TemporaryDirectory(prefix="tanqih-", ignore_cleanup_errors=True) as folder:
        empty = Path(folder) / "empty"         # no project instructions to pick up
        empty.mkdir()
        p = subprocess.Popen(command(key, folder), cwd=empty, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace",
                             creationflags=_NO_WINDOW)
        with _lock:
            _running.add(p)
        try:
            out, err = p.communicate(text, timeout=TIMEOUT)
        except subprocess.TimeoutExpired:
            _kill(p)
            p.communicate()
            raise AssistantError(f"لم يردّ {name} في الوقت المتوقع.") from None
        finally:
            with _lock:
                _running.discard(p)
    try:
        reply, bad = _read(program, out)
    except (ValueError, AttributeError, KeyError):
        reply, bad = out, p.returncode != 0
    if bad or p.returncode:
        msg = " ".join((reply or err or f"exit {p.returncode}").split())[:300]
        if any(k in msg.lower() for k in ("login", "authenticat", "sign in", "signed in")):
            raise AssistantError(f"{SERVICES[program]} غير مسجَّل الدخول. افتح الطرفية واكتب {PROGRAMS[program][0]} "
                                 "وسجّل الدخول، ثم أعد المحاولة.")
        raise AssistantError(f"توقّف {name}: " + msg)
    return reply


def ask_json(key, text):
    try:
        return assist.extract_json(ask(key, text))
    except ValueError:                         # an unreadable reply: once more
        return assist.extract_json(ask(key, text))


def is_open(it):
    return it.get("status") in ("proposed", "pending") and not it.get("edited")


def for_assistant(it):
    """A silence the program found is left out: it was measured from the sound and shortened to a natural
    pause, which someone reading the text only undoes."""
    return is_open(it) and not (it.get("source") == "auto" and it.get("category") == "سكتة")


def _known(p, st):
    """An extra proposal that something in the list already covers (batches overlap)."""
    try:
        a, b = assist.parse_time(p.get("start")), assist.parse_time(p.get("end"))
    except (TypeError, ValueError):
        return False
    if a is None or b is None or b <= a:
        return False
    return any(min(b, i["end"]) - max(a, i["start"]) > 0.5 * min(b - a, max(0.01, i["end"] - i["start"]))
               for i in st["items"] if i.get("confidence") != "none")


def apply_reply(media, analysis, ids, props, name=None):
    """Apply one batch's reply to the state as it is now."""
    with state_guard(media):
        st = load_state(media)
        now_open = {i["id"] for i in st["items"] if is_open(i)}
        use, decided = [], 0
        for p in props:
            iid = str(p.get("id", "")).strip()
            if iid in ids:
                if iid in now_open:
                    use.append(p)
                else:
                    decided += 1               # decided while the assistant was reading
            elif iid.startswith("new") and not _known(p, st):
                use.append(p)
        rep = assist.apply_proposals(st, analysis, use, by="ai", name=name)
        save_state(media, st)
    answered = {str(p.get("id", "")).strip() for p in props}
    return {"applied": len(rep["applied"]), "not_found": len(rep["not_found"]), "decided": decided,
            "failed": len(rep["errors"]) + len(set(ids) - answered)}


def _on_terminate(*_):
    with _lock:
        for p in _running:
            _kill(p)
    os._exit(1)


def run(media, progress, key, ids=None):
    signal.signal(signal.SIGTERM, _on_terminate)      # cancelled: leave no assistant running behind
    program, name, _ = MODELS[key]
    if not find(program):                             # say so before any long work
        raise AssistantError(f"لم أجد أداة {SERVICES[program]} على هذا الجهاز.")
    d = work_dir(media)
    an = load_json(d / "analysis.json")
    if not an:
        raise SystemExit("جهّز الملف أولًا")
    st = load_state(media)
    chosen = {i["id"] for i in st["items"] if for_assistant(i) and (ids is None or i["id"] in ids)}
    if not chosen:
        raise SystemExit("لا بنود مفتوحة بهذا الاختيار.")
    gaps = assist.missing_ranges(st, an, load_transcript(media), chosen)
    if gaps:
        add_transcript(media, gaps, an["duration"], progress, pct0=1, pct1=30)
    base = 30 if gaps else 2
    events = (load_json(d / "events.json", {}) or {}).get("events")
    batches, skipped = assist.export_batches(media.name, st, an, load_transcript(media), frame_db(media),
                                             chosen, events)
    (d / "backups").mkdir(exist_ok=True)
    shutil.copy(d / "state.json", d / "backups" / f"state-{time.strftime('%Y%m%d-%H%M%S')}.json")

    total = {"applied": 0, "not_found": 0, "decided": 0, "failed": len(skipped)}
    stop, error, done = threading.Event(), None, 0

    def work(b):
        if stop.is_set():
            return None
        try:
            return ask_json(key, b["text"])
        except AssistantError:
            stop.set()
            raise

    def report():
        progress(base + (99 - base) * done / len(batches),
                 f"{name}: {done} من {len(batches)} دفعات · حدّد {total['applied']}")

    report()
    with ThreadPoolExecutor(PARALLEL) as pool:
        jobs = {pool.submit(work, b): b for b in batches}
        for f in as_completed(jobs):
            b = jobs[f]
            try:
                props = f.result()
            except AssistantError as e:
                error = error or str(e)
                props = None
            except ValueError as e:                   # two unreadable replies: the other batches go on
                print(f"INFO batch unreadable: {e}", flush=True)
                props = []
            if props is None:
                total["failed"] += len(b["ids"])
                continue
            for k, v in apply_reply(media, an, b["ids"], props, name).items():
                total[k] += v
            done += 1
            report()
    if error:
        raise SystemExit(error + (f" طُبّق ما وصل قبل ذلك ({total['applied']} بندًا)." if done else ""))
    print("RESULT " + json.dumps({"who": name, **total}), flush=True)
    progress(100, f"انتهى {name} من تحديد الحدود")
