#!/usr/bin/env python3
"""Bridge between Claude Code and the Higgsfield desktop app's "Claude · Higgsfield MCP" window.

One script for three hook events on Higgsfield MCP tools:
  PermissionRequest   the call is waiting for the user's OK. If the desktop app is running with
                      approvals on, the request is handed to it and the hook waits for Allow / Deny there.
                      In every other case (app closed or hung, approvals off, no answer in time, any error)
                      the hook prints nothing, so Claude Code shows its own permission prompt as before.
                      It never allows anything the user did not click.
                      Claude Code shows its terminal question at the same time, so it can be answered in
                      either place. An answer given in the terminal is read from the session transcript
                      (the call's tool_result) and reported to the app as decided "by": "terminal".
  PostToolUse         logs the result (job ids, statuses) for the activity list.
  PostToolUseFailure  logs the error.

What Claude Code does with a waiting hook (checked on 2.1.345): Yes in the terminal runs the call and
leaves the hook running; No in the terminal interrupts the turn and sends the hook SIGTERM; an answer
printed by the hook closes the terminal question.

The app and the hook share one folder (no network, so it works from WSL to Windows):
  app.json            heartbeat the app rewrites every few seconds: {pid, version, approvals, beat}
  inbox/*.json        events from the hook; the app reads, keeps and deletes them
  requests/<rid>.json a pending approval, present only while the hook waits
  decisions/<rid>.json the app's answer: {rid, behavior: allow|deny, message}

Folder: $HIGGSFIELD_MCP_DIR, else ~/.higgsfield-mcp (on WSL: the Windows user's home).
Log: logs/hook.log in that folder, one line per step, errors with their traceback (2 MB, then hook.log.1).
"""
import glob
import hashlib
import json
import os
import signal
import sys
import time
import traceback
import uuid

WAIT_SECONDS = int(os.environ.get("HIGGSFIELD_MCP_WAIT", "900"))  # keep below the hook's timeout
ALIVE_SECONDS = 60      # a heartbeat older than this means the app is not running
STALL_SECONDS = 30      # while waiting: a heartbeat that stops changing this long means the app went away
POLL_SECONDS = 0.25
MAX_RESPONSE = 30000    # characters of a tool response kept in the log
TAIL_BYTES = 4_000_000  # how much of the end of the transcript is searched for the call
WATCH_AFTER_STOP = 15   # seconds a detached watcher looks for the terminal's answer once the hook is stopped
WATCH_TERMINAL = 3600   # ... when the question went to the terminal from the start
REJECTED_TEXT = "The user doesn't want to proceed"
LOG_MAX = 2_000_000
# How Claude Code stops a hook. Windows has no SIGHUP (nor fork: there the watcher is skipped).
STOP_SIGNALS = tuple(getattr(signal, name) for name in ("SIGTERM", "SIGINT", "SIGHUP") if hasattr(signal, name))

LOG = {"file": None, "ctx": ""}  # set in main(): the log file and "tool sid key" of this call


def log(message):
    if not LOG["file"]:
        return
    try:
        if os.path.getsize(LOG["file"]) > LOG_MAX:
            os.replace(LOG["file"], LOG["file"] + ".1")
    except OSError:
        pass
    now = time.time()
    stamp = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(now)) + f".{int(now % 1 * 1000):03d}"
    try:
        with open(LOG["file"], "a", encoding="utf-8") as f:
            f.write(f"{stamp} [hook {os.getpid()}] {LOG['ctx']} | {message}\n")
    except OSError:
        pass


def is_wsl():
    try:
        with open("/proc/sys/kernel/osrelease") as f:
            return "microsoft" in f.read().lower()
    except OSError:
        return False


def bridge_dir():
    env = os.environ.get("HIGGSFIELD_MCP_DIR")
    if env:
        return env if os.path.isdir(env) else None
    if is_wsl():
        found = [d for d in glob.glob("/mnt/c/Users/*/.higgsfield-mcp") if os.path.isdir(d)]
        if not found:
            return None
        # Several Windows users: the one whose app beat last.
        return max(found, key=lambda d: os.path.getmtime(os.path.join(d, "app.json"))
                   if os.path.exists(os.path.join(d, "app.json")) else 0)
    d = os.path.expanduser("~/.higgsfield-mcp")
    return d if os.path.isdir(d) else None


def write_atomic(path, data):
    tmp = os.path.join(os.path.dirname(path), f".tmp-{uuid.uuid4().hex}")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
    os.replace(tmp, path)


def emit(base, event):
    inbox = os.path.join(base, "inbox")
    os.makedirs(inbox, exist_ok=True)
    event = {"v": 1, "t": int(time.time() * 1000), **event}
    write_atomic(os.path.join(inbox, f"{event['t']:015d}-{uuid.uuid4().hex[:8]}.json"), event)


def call_key(tool, tool_input):
    """Links a permission request (which has no tool_use_id) to the call's result."""
    raw = tool + "\n" + json.dumps(tool_input, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:16]


def heartbeat(base):
    try:
        with open(os.path.join(base, "app.json"), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


class TerminalAnswer:
    """Follows the session transcript for this call's tool_result, which says how the terminal answered:
    "deny" for a No there, "allow" once the call ran. The tool_use is matched by tool name and input
    (the hook gets no tool_use_id); an earlier identical call that already has its result is skipped."""

    def __init__(self, path, tool, key):
        self.path, self.tool, self.key = path or "", tool, key
        self.open_ids = set()
        self.rest = b""
        try:
            self.pos = max(0, os.path.getsize(self.path) - TAIL_BYTES)
        except OSError:
            self.path = ""
            return
        self.skip_partial = self.pos > 0
        self._read(report=False)

    def poll(self):
        return self._read(report=True) if self.path else None

    def _read(self, report):
        try:
            with open(self.path, "rb") as f:
                f.seek(self.pos)
                chunk = f.read()
        except OSError:
            return None
        if not chunk:
            return None
        self.pos += len(chunk)
        lines = (self.rest + chunk).split(b"\n")
        self.rest = lines.pop()  # an unfinished last line waits for the next read
        if self.skip_partial and lines:
            lines.pop(0)
            self.skip_partial = False
        for line in lines:
            try:
                entry = json.loads(line)
            except ValueError:
                continue
            content = (entry.get("message") or {}).get("content") if isinstance(entry, dict) else None
            if not isinstance(content, list):
                continue
            for block in content:
                if not isinstance(block, dict):
                    continue
                if (block.get("type") == "tool_use" and block.get("name") == self.tool
                        and call_key(self.tool, block.get("input") or {}) == self.key):
                    self.open_ids.add(block.get("id"))
                elif block.get("type") == "tool_result" and block.get("tool_use_id") in self.open_ids:
                    self.open_ids.discard(block.get("tool_use_id"))
                    if report:
                        return "deny" if rejected(entry, block) else "allow"
        return None


def rejected(entry, block):
    if entry.get("toolUseResult") == "User rejected tool use":
        return True
    text = block.get("content")
    if isinstance(text, list):
        text = " ".join(b.get("text", "") for b in text if isinstance(b, dict))
    return bool(block.get("is_error")) and str(text or "").startswith(REJECTED_TEXT)


def watch_terminal(base, info, answer, seconds, fallback=None):
    """Hands the terminal's answer to the app from a detached process, since Claude Code may stop
    this hook (No in the terminal) or never wait for it (the question went to the terminal)."""
    if not answer.path:
        log("no transcript to read, so the terminal's answer cannot be followed"
            + (f"; reported {fallback['ev']}" if fallback else ""))
        if fallback:
            emit(base, {**fallback, **info})
        return
    try:
        pid = os.fork()
    except (AttributeError, OSError) as err:  # AttributeError: no fork on Windows
        log(f"could not start the watcher: {err}")
        pid = -1
    if pid != 0:
        if pid > 0:
            log(f"watcher {pid} follows the terminal's answer for up to {seconds} s")
        if pid < 0 and fallback:
            emit(base, {**fallback, **info})
        return
    # The child: its own session, so Claude Code stopping the hook does not stop it, and no
    # stdout, so Claude Code is not left waiting on the pipe.
    try:
        os.setsid()
        null = os.open(os.devnull, os.O_RDWR)
        for fd in (0, 1, 2):
            os.dup2(null, fd)
        for sig in STOP_SIGNALS:
            signal.signal(sig, signal.SIG_DFL)
        start = time.time()
        end = start + seconds
        while time.time() < end:
            got = answer.poll()
            if got:
                emit(base, {"ev": "decided", "by": "terminal", "behavior": got, **info})
                log(f"watcher: the terminal answered {got} ({time.time() - start:.1f} s in); reported to the app")
                break
            time.sleep(1)
        else:
            log(f"watcher: no answer in the transcript after {seconds} s"
                + (f"; reported {fallback['ev']}" if fallback else "; stopped"))
            if fallback:
                emit(base, {**fallback, **info})
    except Exception:
        log("watcher error:\n" + traceback.format_exc())
    finally:
        os._exit(0)


def response_text(resp):
    """An MCP tool response as plain text: content blocks joined, anything else as JSON."""
    if isinstance(resp, str):
        text = resp
    elif isinstance(resp, list):
        parts = [b.get("text", "") for b in resp if isinstance(b, dict) and b.get("type") == "text"]
        text = "\n".join(parts) if parts else json.dumps(resp, ensure_ascii=False)
    elif isinstance(resp, dict) and isinstance(resp.get("content"), list):
        return response_text(resp["content"])
    else:
        text = json.dumps(resp, ensure_ascii=False)
    return text[:MAX_RESPONSE]


def common(data):
    tool = data.get("tool_name") or ""
    tool_input = data.get("tool_input") or {}
    return {
        "sid": data.get("session_id") or "",
        "cwd": data.get("cwd") or "",
        "tool": tool,
        "key": call_key(tool, tool_input),
    }


def ask(base, data):
    info = common(data)
    tool_input = data.get("tool_input") or {}
    rid = uuid.uuid4().hex
    LOG["ctx"] += f" rid={rid[:8]}"
    answer = TerminalAnswer(data.get("transcript_path"), info["tool"], info["key"])
    log("permission asked; transcript " + (f"{answer.path} (earlier identical calls still open: {len(answer.open_ids)})"
                                           if answer.path else "not available"))
    beat = heartbeat(base)
    now = time.time()
    age = now - beat.get("beat", 0) / 1000 if beat else None
    alive = bool(beat) and age < ALIVE_SECONDS
    if not alive or not beat.get("approvals", True):
        why = ("the app is not running" + (f" (last heartbeat {age:.0f} s ago)" if beat else " (no heartbeat file)")
               if not alive else "approvals are off in the app")
        log(f"{why}: Claude Code asks in the terminal only")
        emit(base, {"ev": "ask", "via": "terminal", "rid": rid, **info, "input": tool_input})
        watch_terminal(base, {"rid": rid}, answer, WATCH_TERMINAL)
        return None

    requests_dir = os.path.join(base, "requests")
    decisions_dir = os.path.join(base, "decisions")
    os.makedirs(requests_dir, exist_ok=True)
    os.makedirs(decisions_dir, exist_ok=True)
    request_file = os.path.join(requests_dir, rid + ".json")
    decision_file = os.path.join(decisions_dir, rid + ".json")

    # The answer file goes before the request file: the app reads a missing request file as "the hook
    # has finished" and deletes any answer file still there as unused.
    def clear():
        for f in (decision_file, request_file):
            try:
                os.remove(f)
            except OSError:
                pass

    # The outcome reaches the app before its card goes, so the app knows why the card went.
    def finish(ev, extra=None):
        emit(base, {"ev": ev, "rid": rid, **info, **(extra or {})})
        clear()

    # Claude Code stops the hook: No in the terminal (the transcript then holds the rejection),
    # Esc, or the session ended. The card leaves the app at once; the watcher reports which it was.
    def stopped(sig, _frame):
        clear()
        log(f"Claude Code stopped the hook (signal {sig}) after {time.time() - now:.1f} s: "
            "No or Esc in the terminal, or the session ended; card removed")
        watch_terminal(base, {"rid": rid}, answer, WATCH_AFTER_STOP, fallback={"ev": "withdrawn", "rid": rid})
        os._exit(0)
    for sig in STOP_SIGNALS:
        signal.signal(sig, stopped)

    deadline = now + WAIT_SECONDS
    write_atomic(request_file, {
        "v": 1, "rid": rid, "t": int(now * 1000), "wait": WAIT_SECONDS, **info,
        "input": tool_input, "mcp_server": data.get("mcp_server"),
        "touch": 5,  # this hook touches the file every 5 s; a file that stops changing means it was killed
    })
    emit(base, {"ev": "ask", "via": "app", "rid": rid, **info, "input": tool_input})
    log(f"the app is up (heartbeat {age:.1f} s ago): card shown, waiting up to {WAIT_SECONDS} s "
        "for the app or the terminal")

    last_beat, last_change, last_check, last_read = beat.get("beat"), time.time(), 0, 0
    while time.time() < deadline:
        if os.path.exists(decision_file):
            try:
                with open(decision_file, encoding="utf-8") as f:
                    decision = json.load(f)
            except (OSError, ValueError):
                time.sleep(POLL_SECONDS)  # still being written
                continue
            behavior = decision.get("behavior")
            if decision.get("rid") != rid or behavior not in ("allow", "deny"):
                log(f"unreadable answer file from the app: {decision!r}; left to the terminal")
                finish("withdrawn", {"error": "unreadable decision"})
                watch_terminal(base, {"rid": rid}, answer, WATCH_TERMINAL)
                return None
            message = str(decision.get("message") or "").strip()
            finish("decided", {"behavior": behavior, "message": message})
            log(f"the app answered {behavior} after {time.time() - now:.1f} s"
                + (" with a note" if message else "") + "; answer given to Claude Code")
            out = {"behavior": behavior}
            if behavior == "deny":
                out["message"] = ("Denied in the Higgsfield app"
                                  + (f": {message}" if message else ". Do not resend it unchanged."))
            return {"hookSpecificOutput": {"hookEventName": "PermissionRequest", "decision": out}}
        if time.time() - last_read >= 1:
            last_read = time.time()
            got = answer.poll()
            if got:  # answered in the terminal: Claude Code no longer needs this hook's answer
                finish("decided", {"behavior": got, "by": "terminal"})
                log(f"the terminal answered {got} (the call's result is in the transcript, "
                    f"{time.time() - now:.1f} s after asking); card removed")
                return None
        if time.time() - last_check > 5:
            last_check = time.time()
            try:
                os.utime(request_file, None)
            except OSError as err:
                log(f"could not touch the request file: {err}")
            beat = heartbeat(base) or {}
            if beat.get("beat") != last_beat:
                last_beat, last_change = beat.get("beat"), time.time()
            if time.time() - last_change > STALL_SECONDS or beat.get("approvals") is False:
                log("approvals were turned off in the app" if beat.get("approvals") is False
                    else f"the app's heartbeat stopped for {time.time() - last_change:.0f} s")
                finish("withdrawn", {"error": "the app stopped answering; asked in the terminal"})
                watch_terminal(base, {"rid": rid}, answer, WATCH_TERMINAL)
                return None
        time.sleep(POLL_SECONDS)
    finish("expired")
    log(f"no answer from the app in {WAIT_SECONDS} s; left to the terminal")
    watch_terminal(base, {"rid": rid}, answer, WATCH_TERMINAL)
    return None


def main():
    data = json.load(sys.stdin)
    if not str(data.get("tool_name", "")).startswith("mcp__claude_ai_Higgsfield__"):
        return
    base = bridge_dir()
    if not base:
        return
    os.makedirs(os.path.join(base, "logs"), exist_ok=True)
    LOG["file"] = os.path.join(base, "logs", "hook.log")
    event = data.get("hook_event_name")
    tool = str(data.get("tool_name")).split("__")[-1]
    LOG["ctx"] = f"{event} {tool} sid={str(data.get('session_id'))[:8]} key={common(data)['key'][:8]}"
    if event == "PermissionRequest":
        out = ask(base, data)
        if out:
            print(json.dumps(out))
            log(f"printed the decision: {out['hookSpecificOutput']['decision']['behavior']}")
        else:
            log("printed nothing: the terminal's question decides")
    elif event == "PostToolUse":
        log(f"the call ran ({data.get('duration_ms')} ms); result sent to the app")
        emit(base, {"ev": "done", "id": data.get("tool_use_id"), **common(data),
                    "input": data.get("tool_input") or {},
                    "resp": response_text(data.get("tool_response")),
                    "ms": data.get("duration_ms")})
    elif event == "PostToolUseFailure":
        log(f"the call failed: {str(data.get('error') or '')[:200]}")
        emit(base, {"ev": "failed", "id": data.get("tool_use_id"), **common(data),
                    "input": data.get("tool_input") or {},
                    "error": str(data.get("error") or "")[:MAX_RESPONSE],
                    "interrupted": bool(data.get("is_interrupt"))})


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception:
        log("error, so Claude Code asks in the terminal as usual:\n" + traceback.format_exc())
        # never block Claude Code: no output means the normal permission prompt
