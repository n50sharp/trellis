#!/usr/bin/env python3
"""v1.4.0 cu12e/cu21 desktop regression driver. It does what the owner does (design docs/v1.4.0/cu0-computer-use-design.md sections 7, 8;
structure from scripts/regress-page-chat/driver.py): Ryzen has no minion, so a mission can only answer "cannot run desktop apps"
(verified live 21 Dec 2026, all 12 requests ended never_planned). The Overlord chat does run the app. Every answer it reads is written
for what Ryzen really sends (docs/v1.4.0/cu20-desktop-open-close-diagnose.md Evidence C; the raw replies are testdata/real-*.json).
One request is:

  1. wait until the Overlord chat is idle (never talk over a turn);
  2. list the app's windows on the machine (remote.sh windows). One this run opened (opened.json) is closed; one it did not open is
     never closed: the request is refused and the reason names the window;
  3. open the app as the owner does, once: POST /mission/api/missions/_none/open-app {node_id, desktop_app} (the agent cannot launch), then
     find the program's real window by its program id (window.pid): Excel's answer names its start-up window, gone in seconds;
  4. a clean place to work: in Notepad a new empty tab of this run's own (remote.sh uia newtab), never a tab Windows brought back, which may be the
     owner's; Calculator cleared (uia blank); then read to check. A new empty tab that cannot be proven means the request is not asked;
  5. POST /mission/api/assist {screen: operate, text} in the page's own session (never New chat), the leading "Open X" rewritten to
     "X is already open.", every other word identical; poll the chat and its live step lines every POLL_S;
  6. read the app's final text back (remote.sh uia read), close the run's own Notepad tab (uia endtab) and the window it opened (remote.sh close),
     and fetch the file a Save row asked for from the scratch folder (remote.sh get). Kheira's close-app is not
     used: it answers 501 for every desktop window. A window that asks to save is reported, never saved: the program this run
     started is then ended (remote.sh forceclose) if no window of somebody else is in it.

Asks in the chat are answered by the harness, never by the model: EVERY ask is answered yes (the app, real mouse and keyboard, Save As, Enter and
all others) and written down with its text and answer (owner, 22 Dec 2026), so a run can move the real mouse and type with the real keyboard.
One exception, because it protects the owner's own files: a final Save is answered no when the harness itself reads a path in the File name box
that is outside this run's scratch folder (save_answer). The chat's own stop is pressed only after SILENT_S (9 minutes) with no new step and no new message; the
fleet-wide stop is never used. It never changes a model or a setting.

  driver.py preflight <base> <out-dir>           exit 0 when nothing else runs, 2 (STOP line) when a mission runs
  driver.py run <base> <out-dir> <label> [tsv]   one request of requests.tsv (or of the tsv given: run.sh --set apps passes
                                                 requests_apps.tsv); writes <out-dir>/<label>.json (+ .raw.json, .jsonl)
  driver.py notrun <out-dir> <reason> <label>... these requests are not run, and why; writes <out-dir>/<label>.json for the checker
  driver.py leftcheck <out-dir>                  after the last request: exit 1 when a window this run opened is still there
Env: REGRESS_MACHINE (the node id open-app names, default overlord), REGRESS_SCRATCH (the Windows scratch folder on the machine),
     REGRESS_IDLE_WAIT (seconds to wait for an idle chat, default 1200), REGRESS_SSH_HOST (for remote.sh)."""
import importlib.util
import json
import ntpath
import os
import re
import ssl
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location("regress_desktop_analyse", os.path.join(HERE, "analyse.py"))  # python3 -I: no sys.path entry
analyse = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(analyse)
CTX = ssl.create_default_context()
POLL_S = 2
SILENT_S = 540  # 9 minutes: 4 tries x 120 s egress cut + backoff is about 487 s, so a slow but living turn is never stopped
IDLE_WAIT_S = 1200
VIEW_TRIES = 12  # reads until Google Earth's view stands still (a few seconds each)
OPEN_WAIT_S = 60  # one window list over ssh takes a few seconds; Excel's and Google Earth's real windows come after their first one
# The `app` of a pane list row is the name open-app was given, lower case (auxiliary/packages/pane/src/desktop/node.ts), not the program's file
# name; the display name is the owner's word for the app and what open-app is given.
APP_IDS = {"notepad": ("desktop:notepad", "Notepad"), "calculator": ("desktop:calculator", "Calculator"), "paint": ("desktop:paint", "Paint"),
           "earth": ("desktop:google earth pro", "Google Earth Pro"), "excel": ("desktop:excel", "Excel")}
# The program that shows each app's windows, and the title when that program shows other apps too: ApplicationFrameHost is the one
# Windows program behind every Store app's window, so Calculator's program id says nothing about which window it is.
SHARED_HOST = "applicationframehost"
APP_PROGRAMS = {"notepad": ("notepad", None), "calculator": (SHARED_HOST, "Calculator"), "paint": ("mspaint", None),
                "earth": ("googleearth", None), "excel": ("excel", None)}
WINDOW_RE = re.compile(r"^W handle=(\d+) pid=(\d+) proc=(\S*) class=(.*?) title=\[(.*)\]$")
STARTUP_RE = re.compile(r"^opening - ", re.I)  # Excel's start-up window "Opening - Excel"
CRASH_RE = re.compile(r"crash detected", re.I)  # Google Earth asks this first after a force-close; closing it shows the real window
DIALOG_CLASSES = ("#32770", "NUIDialog")  # Windows' and Office's own dialog boxes
INPUT_RE = re.compile(r"real mouse|keyboard|foreground|to the front", re.I)
# the words of auxiliary/packages/mission/src/assist/approvals.ts, then the per-app question of pane/src/desktop/consent.ts
CONSENT_RE = re.compile(r"^\s*(?:i need your approval to do this:\s*)?let kheira use\b", re.I)
# the asks that can be the final Save of a Save As window, in the words of pane/src/desktop/driver.ts: the Save button (not "Save as" or a menu
# item), Enter, alt+s. Only for these is the File name box read
SAVE_PRESS_RE = re.compile(r'^\s*(?:i need your approval (?:to do this|before this step):\s*)?windows desktop: (?:'
                           r'(?P<button>(?:invoke|click on|double click on) (?:pane|button|splitbutton) "save"(?: at \d+,\d+)? (?:on|in) )'
                           r'|press the key (?:(?:(?:ctrl|shift)\+)*(?:enter|return)|alt\+s) (?:on|in) )', re.I)
FILEBOX_RE = re.compile(r'^filename "(.*)"$')
TAB_RE = re.compile(r"^tab ([\d.-]+)$")
VIEW_RE = re.compile(r"^view drawn .*sha256:([0-9a-f]{16})$")
ASSIST_GET = "/mission/api/assist?screen=operate"
OPEN_APP = "/mission/api/missions/_none/open-app"


def classify_ask(text):
    """What the transcript calls an ask: consent = the per-app approval; input = foreground/real input; act = a sensitive act such as Save
    (counted as an ask shown). The answer does not depend on it (save_answer)."""
    if INPUT_RE.search(text or ""):
        return "input"
    if CONSENT_RE.search(text or ""):
        return "consent"
    return "act"


def already_open(text, name):
    """The request as the owner says it once the app is open: a leading "Open <app>" becomes "<app> is already open." and every other
    word stays. "Open the picture <file> in <app>." keeps its file ("<app> is already open. Open the picture <file> in it.")."""
    n = re.escape(name)
    m = re.match(rf"Open the picture (.+?) in {n}\.\s*", text)
    if m:
        return f"{name} is already open. Open the picture {m.group(1)} in it. {text[m.end():]}".rstrip()
    m = re.match(rf"Open {n}\b(?:,| and|\.)?\s*", text)
    if m:
        rest = text[m.end():]
        return f"{name} is already open. {rest[:1].upper()}{rest[1:]}"
    return f"{name} is already open. {text}"


def _walk(x):
    if isinstance(x, dict):
        yield x
        for v in x.values():
            yield from _walk(v)
    elif isinstance(x, list):
        for v in x:
            yield from _walk(v)


def transcript_chat(label, pane_id, resp, msgs, asks, secs, stopped, look, status=None, reason=""):
    """The transcript analyse.py reads. reply = what the chat answered; fresh_look = the app's own text read back after the turn."""
    reply = str((resp or {}).get("say") or "")
    if not reply:
        reply = "\n".join(str(m.get("text") or "") for m in msgs or [] if isinstance(m, dict) and m.get("role") == "agent" and not m.get("approval") and m.get("text"))
    model = next((d["model"] for d in _walk([resp, msgs]) if isinstance(d.get("model"), str)), None)
    # the real chat carries neither a model name nor a call count today, so both are None: "not measured", never 0
    calls = next((d["model_requests"] for d in _walk([resp, msgs]) if isinstance(d.get("model_requests"), int)), None)
    status = status or ("stopped" if stopped else "done" if reply else "no_reply")
    t = {"label": label, "pane_id": pane_id, "model": model, "status": status, "stopped_by_harness": bool(stopped), "secs": secs,
         "model_calls": calls, "asks": list(asks), "reply": reply, "gates": [], "fresh_look": list(look), "files": {}}
    if reason:
        t["reason"] = reason
    return t


# ---- live part (needs the node; selftest.py runs it against a fake node, never against Ryzen) ----

def call(base, method, path, body=None, timeout=60):
    data = json.dumps(body).encode() if body is not None else None
    # trellis-login: the owner's own request header (as the standing driver_ryzen.py and docs/v1.3.2/ob0/run_ob0.py send it)
    req = urllib.request.Request(base + path, data=data, method=method,
                                 headers={"Content-Type": "application/json", "Accept": "application/json", "trellis-login": "1"})
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=CTX) as r:
            t = r.read().decode()
            return r.status, (json.loads(t) if t.strip() else {})
    except urllib.error.HTTPError as e:
        raw = e.read().decode(errors="replace")[:500]
        try:
            return e.code, json.loads(raw)
        except ValueError:
            return e.code, {"raw": raw}
    except Exception as e:  # network trouble is logged; the poll goes on
        return 0, {"error": str(e)[:300]}


def _message(resp):
    """The plain words of an error answer."""
    err = (resp or {}).get("error")
    if isinstance(err, dict):
        return str(err.get("message") or err.get("code") or "")
    return str(err or (resp or {}).get("raw") or "")[:200]


def preflight(base, out_dir):
    st, v = call(base, "GET", "/mission/api/version")
    if st != 200:
        print(f"STOP: the node does not answer GET /mission/api/version ({st}). Nothing was started.")
        return 2
    st, ms = call(base, "GET", "/mission/api/missions")
    st2, machines = call(base, "GET", "/mission/api/machines")
    with open(os.path.join(out_dir, "preflight.json"), "w", encoding="utf-8") as f:
        json.dump({"version": v, "missions": ms, "machines": machines}, f, indent=1)
    if st != 200:
        print(f"STOP: GET /mission/api/missions answered {st}. Nothing was started.")
        return 2
    running = [m.get("id") or m.get("mission_id") for m in (ms.get("missions") or []) if str(m.get("state", "")).lower() == "running"]
    if running:
        print(f"STOP: mission(s) {', '.join(map(str, running))} are running; one live run at a time. Nothing was started.")
        return 2
    print(f"node {v.get('version', v)}; no mission running; machines answer {st2}")
    return 0


def read_row(label, tsv=None):
    tsv = tsv or os.path.join(HERE, "requests.tsv")
    row = next((r for r in analyse.read_requests(tsv) if r["label"] == label), None)
    if row is None:
        raise SystemExit(f"STOP: no request {label} in {os.path.basename(tsv)}")
    return row


def not_run(out_dir, reason, labels):
    for label in labels:
        with open(os.path.join(out_dir, f"{label}.json"), "w", encoding="utf-8") as f:
            json.dump({"label": label, "status": "not_run", "reason": reason}, f, indent=1)
    return 0


def _remote(*args, timeout=90):
    try:
        p = subprocess.run(["bash", os.path.join(HERE, "remote.sh"), *args], capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return 1, [f"STOP: remote.sh {args[0]} gave no answer in {timeout} s"]
    return p.returncode, [ln for ln in (p.stdout.strip() or p.stderr).splitlines() if ln.strip()]


def _remote_ok(*args):
    """(True, the lines after "ok") or (False, the STOP lines) of a remote.sh verb that works in the owner's session."""
    rc, out = _remote(*args, timeout=180)
    ok = rc == 0 and bool(out) and out[0] == "ok"
    return ok, (out[1:] if ok else out)


def remote_exists(path):
    out = _remote("exists", path)[1]
    return True if out and out[-1] == "yes" else False if out and out[-1] == "no" else None


def remote_uia(mode, win, *extra):
    """One look at (or one act of the harness in) a window over ssh, in the owner's session: (ok, lines). The modes and lines are listed at the top
    of remote.sh (read, blank, newtab, endtab, filebox)."""
    return _remote_ok("uia", mode, str(win["pid"]), str(win["handle"]), *extra)


def first_match(regex, lines):
    return next((m.group(1) for m in map(regex.match, lines) if m), None)


def new_tab(win):
    """(tab id, "") of a new, empty Notepad tab this run made and that is in front, or (None, why). Nothing is typed or emptied to get there."""
    ok, lines = remote_uia("newtab", win)
    tab = first_match(TAB_RE, lines) if ok else None
    if not tab:
        return None, " | ".join(lines)[:200] or "no answer"
    ok, lines = remote_uia("read", win)
    held = holds_text("notepad", lines)
    if not ok or first_match(TAB_RE, lines) != tab or held:
        return None, f'the tab in front holds "{held[0][:80]}"' if held else "the read after it does not show the new tab in front"
    return tab, ""


def settled_view(win):
    """Google Earth's 3D view once two reads in a row are the same drawn picture, else None: a view that still draws itself proves no change."""
    last = None
    for _ in range(VIEW_TRIES):
        ok, lines = remote_uia("read", win)
        view = first_match(VIEW_RE, lines) if ok else None
        if view and view == last:
            return view
        last = view
        time.sleep(POLL_S)
    return None


def box_place(name, scratch):
    """Where the File name box puts the file: True inside this run's scratch folder, False outside it, None when it names no folder (a bare or
    relative name, so the window's own folder, which is not read)."""
    if not re.match(r"[a-z]:|[\\/%]", name, re.I):
        return None
    inside, path = (ntpath.normpath(p).lower() + "\\" for p in (scratch, name))
    return path.startswith(inside)


def save_answer(ask_text, scratch, win, wants_file):
    """(yes?, why, unseen) for one ask. Every ask gets a yes but one (owner, 22 Dec 2026): a final Save while the File name box, read by the
    harness now, holds a path outside this run's scratch folder. The agent waits for the answer, so the box cannot change in between. unseen:
    a yes to a Save whose box did not say where the file goes, so the result has to say where it landed."""
    press = SAVE_PRESS_RE.match(ask_text)
    if not press:
        return True, "", False
    ok, lines = remote_uia("filebox", win)
    names = [m.group(1).strip().strip('"') for m in map(FILEBOX_RE.match, lines) if m] if ok else []
    places = [box_place(n, scratch) for n in names if n]
    for name, inside in zip(filter(None, names), places):
        if inside is False:
            return False, f"the File name box shows {name}, which is outside this run's scratch folder", False
    if places and all(places):
        return True, f"the File name box shows {' | '.join(filter(None, names))}", False
    said = " | ".join(filter(None, names)) if places else " | ".join(lines)[:200] or "no answer"
    # an Enter or alt+s on a row that asks for no file is mostly no Save at all, so only the Save button is reported there
    return True, f"the File name box does not say where the file goes: {said}", bool(wants_file or press["button"])


def save_note(name, path, there):
    """What the result says after a yes to a Save whose File name box did not say where the file goes."""
    head = "the File name box did not say where a Save went"
    if not name:
        return f"{head}; this row asks for no file, so none was looked for"
    if there:
        return f"{head}; {name} landed at {path}"
    if there is None:
        return f"{head}; it is not known whether {name} is at {path}"
    return f"{head}; {name} was not found: it is not at {path} (other folders were not searched)"


def read_saved(path):
    """What a saved file holds: {"text"} of a text file, {"cells"} of the first sheet of a workbook, or {"error"}."""
    try:
        if path.endswith(".xlsx"):
            return {"cells": workbook_cells(path)}
        with open(path, "rb") as f:
            raw = f.read()
        return {"text": raw.decode("utf-16" if raw[:2] in (b"\xff\xfe", b"\xfe\xff") else "utf-8-sig").strip()}
    except (OSError, ValueError, LookupError, zipfile.BadZipFile, ET.ParseError) as e:
        return {"error": f"{type(e).__name__}: {e}"[:200]}


def workbook_cells(path):
    ns = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"

    def text(node):
        return "".join(x.text or "" for x in node.iter(ns + "t"))
    cells = {}
    with zipfile.ZipFile(path) as z:
        shared = [text(si) for si in ET.fromstring(z.read("xl/sharedStrings.xml")).findall(ns + "si")] if "xl/sharedStrings.xml" in z.namelist() else []
        for c in ET.fromstring(z.read("xl/worksheets/sheet1.xml")).iter(ns + "c"):
            v = c.findtext(ns + "v")
            if c.get("t") == "inlineStr":
                cells[c.get("r")] = text(c)
            elif v is not None and c.get("t") == "s":
                cells[c.get("r")] = shared[int(v)]
            elif v is not None:
                cells[c.get("r")] = v[:-2] if v.endswith(".0") else v
    return cells


def remote_windows():
    """The windows of the five apps on the owner's desktop, or None when the machine did not say."""
    ok, lines = _remote_ok("windows")
    if not ok:
        return None
    return [{"handle": int(m[1]), "pid": int(m[2]), "proc": m[3], "class": m[4], "title": m[5]} for m in map(WINDOW_RE.match, lines) if m]


def holds_text(app, lines):
    """What the place to work still holds (Notepad: any text in the tab in front; Calculator: a display other than 0)."""
    if app == "notepad":
        return [m.group(1) for ln in lines for m in [re.match(r'^text "(.+)"$', ln, re.S)] if m]
    if app == "calculator":
        return [m.group(1) for ln in lines for m in [re.match(r"^Display is (?!0$)(.+)$", ln)] if m]
    return []


def app_panes(panes, app_id):
    return [p for p in panes or [] if str(p.get("pane_id", "")).startswith("desktop:") and p.get("app") == app_id]


def app_windows(wins, app):
    proc, title = APP_PROGRAMS[app]
    return [w for w in wins if w["proc"].lower() == proc and (title is None or w["title"] == title)]


def same_window(a, b):
    return (a["handle"], a["pid"]) == (b["handle"], b["pid"])


class Opened:
    """<out-dir>/opened.json: the windows this run opened and has not closed. Only these are ever closed; remote.sh close reads the same
    file (REGRESS_OPENED) and refuses any other window."""

    def __init__(self, out_dir):
        self.path = os.path.join(out_dir, "opened.json")

    def all(self):
        try:
            with open(self.path, encoding="utf-8") as f:
                return list(json.load(f))
        except FileNotFoundError:
            return []

    def _write(self, wins):
        with open(self.path, "w", encoding="utf-8") as f:
            json.dump(wins, f)

    def add(self, win, app):
        self._write([w for w in self.all() if not same_window(w, win)] + [{"handle": win["handle"], "pid": win["pid"], "app": app, "title": win["title"]}])

    def drop(self, gone):
        self._write([w for w in self.all() if not gone(w)])

    def has(self, win):
        return any(same_window(w, win) for w in self.all())


def may_end_program(opened, win):
    """Ending a program discards what is in it, so only when every window of the app is this run's own: one its open-app made, or a dialog
    box of that program."""
    wins = remote_windows()
    if wins is None:
        return False
    ours = [w for w in opened.all() if w["app"] == win["app"]]
    for w in app_windows(wins, win["app"]):
        dialog = w["class"] in DIALOG_CLASSES and w["proc"].lower() != SHARED_HOST and any(o["pid"] == w["pid"] for o in ours)
        if not dialog and not any(same_window(o, w) for o in ours):
            return False
    return True


def close_ours(opened, win, rec):
    """Close one window of opened.json. True when it is gone. A window that asks to save is reported and never saved."""
    ok, lines = _remote_ok("close", str(win["handle"]), str(win["pid"]))
    said = lines[0] if ok and lines else " | ".join(lines)[:300] or "no answer"
    state = said.split(" ", 1)[0] if ok else "failed"
    rec("close", window=win, state=state, said=said)
    if state in ("closed", "gone"):
        opened.drop(lambda w: same_window(w, win))
        return True
    if may_end_program(opened, win):
        rc, out = _remote("forceclose", win["app"])
        rec("forceclose", app=win["app"], ok=rc == 0, lines=out)
        if rc == 0:
            opened.drop(lambda w: w["app"] == win["app"])
            return True
    else:
        rec("forceclose_not_done", app=win["app"], reason="a window this run did not open is in the same app, or the window list did not answer")
    if state == "running":  # its window is gone; only the program lingers
        opened.drop(lambda w: same_window(w, win))
        return True
    return False


def find_window(opened, app, handle, pid, rec):
    """The program's real window after open-app, by program id, or None when it does not come in OPEN_WAIT_S. The window the answer named is
    taken when it is there and is not a start-up window; Google Earth's crash question is closed first (it is ours)."""
    deadline = time.time() + OPEN_WAIT_S
    asked = set()
    while True:
        mine = [w for w in app_windows(remote_windows() or [], app) if w["pid"] == pid and (w["handle"] == handle or w["proc"].lower() != SHARED_HOST)]
        for w in mine:
            if CRASH_RE.search(w["title"]) and w["handle"] not in asked:
                asked.add(w["handle"])
                opened.add(w, app)
                rec("crash_question_closed", window=w, answer=_remote_ok("close", str(w["handle"]), str(w["pid"]))[1])
        real = [w for w in mine if not CRASH_RE.search(w["title"]) and not STARTUP_RE.search(w["title"]) and w["class"] not in DIALOG_CLASSES]
        if real:
            win = next((w for w in real if w["handle"] == handle), real[0])
            opened.drop(lambda o: o["app"] == app and not any(same_window(o, w) for w in mine))  # the start-up window or crash question, now gone
            for w in real:  # the app had no window before our open, so every window of this program came with it (Notepad brings old ones back)
                opened.add(w, app)
            return win
        if time.time() >= deadline:
            return None
        time.sleep(POLL_S)


def leftcheck(out_dir):
    """After the last request: 0 when no window this run opened is left, else 1."""
    wins = remote_windows()
    if wins is None:
        print("FAIL: the window list of the machine did not answer, so it is not known what is left open")
        return 1
    opened, left = Opened(out_dir), []
    for app in APP_PROGRAMS:
        for w in app_windows(wins, app):
            if opened.has(w):
                left.append(f'{w["title"]} (desktop:{w["handle"]})')
            else:
                print(f'not opened by this run, left alone: {w["title"]} (desktop:{w["handle"]})')
    print(f"FAIL: left open by this run: {', '.join(left)}" if left else "left open by this run: none")
    return 1 if left else 0


def run(base, out_dir, label, tsv=None):
    row = read_row(label, tsv)
    scratch = os.environ.get("REGRESS_SCRATCH", "")
    node_id = os.environ.get("REGRESS_MACHINE") or "overlord"
    idle_wait = float(os.environ["REGRESS_IDLE_WAIT"]) if "REGRESS_IDLE_WAIT" in os.environ else float(IDLE_WAIT_S)
    with open(os.path.join(out_dir, "plan.json"), encoding="utf-8") as f:
        plan = json.load(f)
    image = scratch + "\\" + plan.get("images", {}).get(label, "") if row["kind"] != "task" else ""
    app = row["app"]
    app_id, app_name = APP_IDS[app]
    text = already_open(row["text"].replace("{scratch}", scratch).replace("{image}", image), app_name)
    log = open(os.path.join(out_dir, f"{label}.jsonl"), "a", buffering=1, encoding="utf-8")
    opened = Opened(out_dir)
    os.environ["REGRESS_OPENED"] = opened.path  # remote.sh close reads it

    def rec(kind, **kw):
        log.write(json.dumps({"t": time.time(), "kind": kind, **kw}, ensure_ascii=False) + "\n")

    def panes():
        st, d = call(base, "GET", f"/mission/api/minion-panes?node={urllib.parse.quote(node_id)}")
        return (d.get("panes") or []) if st == 200 and isinstance(d, dict) else None

    def finish(status, reason="", pane_id=None, resp=None, msgs=None, asks=(), secs=0.0, stopped=False, look=(), extra=None):
        t = transcript_chat(label, pane_id, resp, msgs, asks, secs, stopped, look, status=status, reason=reason)
        t.update({"chat_turn": False, "pane_listed": False, **(extra or {})})
        with open(os.path.join(out_dir, f"{label}.raw.json"), "w", encoding="utf-8") as f:
            json.dump({"resp": resp, "msgs": msgs or [], "panes_left": panes()}, f, indent=1)
        with open(os.path.join(out_dir, f"{label}.json"), "w", encoding="utf-8") as f:
            json.dump(t, f, indent=1)
        print(json.dumps({"label": label, "pane": pane_id, "secs": secs, "status": t["status"], **({"reason": reason} if reason else {}),
                          "asks": len(asks), "stopped": bool(stopped)}))
        return 0

    # 1. the chat is idle: another turn (the owner's or a leftover) is never talked over
    t_idle = time.time()
    while True:
        st, d = call(base, "GET", ASSIST_GET, timeout=20)
        if st == 200 and not d.get("working"):
            break
        if time.time() - t_idle >= idle_wait:
            reason = f"the Overlord chat stayed busy for {idle_wait:g} s (HTTP {st}); nothing was opened and nothing was asked"
            rec("busy", reason=reason)
            return finish("refused", reason)
        time.sleep(POLL_S)

    # 2. leftover windows of this app: only one this run opened is closed; any other is refused by name
    before = remote_windows()
    if before is None:
        return finish("refused", "the window list of the machine did not answer, so leftover windows cannot be told apart; nothing was opened")
    left = app_windows(before, app)
    for w in left:
        if not opened.has(w):
            rec("leftover_refused", window=w)
            return finish("refused", f'a {app_name} window that this harness did not open is already there: "{w["title"]}" (desktop:{w["handle"]}). '
                                     f"It is not closed; close it yourself and run again")
    for w in left:
        if opened.has(w) and not close_ours(opened, {**w, "app": app}, rec):
            return finish("refused", f'the {app_name} window "{w["title"]}" (desktop:{w["handle"]}) that an earlier request of this run opened does not '
                                     f"close; nothing was opened")

    # 3. open the app as the owner does, once
    st, d = call(base, "POST", OPEN_APP, {"node_id": node_id, "desktop_app": app_name}, timeout=120)
    rec("open", status=st, resp=d)
    if st != 200:
        return finish("never_opened", f"{app_name} did not open: open-app answered {st}: {_message(d)}")
    named = re.fullmatch(r"desktop:(\d+)", str(d.get("pane_id") or ""))
    if not named:
        return finish("never_opened", f"{app_name} did not open: open-app answered {st} but gave no window (no pane_id)")
    pid = (d.get("window") or {}).get("pid")
    if not isinstance(pid, int):
        return finish("never_opened", f"{app_name} opened as {d['pane_id']} but open-app gave no program id (window.pid), so its window cannot be found",
                      pane_id=d["pane_id"])
    opened.add({"handle": int(named[1]), "pid": pid, "title": str(d.get("title") or "")}, app)

    mine_tab, extra = None, {}  # the Notepad tab this run made; what else the checker must know

    def close_all():
        """Close what this run opened of the app, its own Notepad tab first; the windows that stay."""
        if mine_tab:
            ok, lines = remote_uia("endtab", win, mine_tab)
            rec("endtab", ok=ok, tab=mine_tab, lines=lines)
            if not ok:
                extra["tab_left"] = " | ".join(lines)[:200] or "no answer"
        return [w for w in opened.all() if w["app"] == app and opened.has(w) and not close_ours(opened, w, rec)]

    def leave(status, reason, pane_id, **more):
        stay = close_all()
        return finish(status, reason, pane_id=pane_id, extra={**more, **extra, **({"left_open": f"desktop:{stay[0]['handle']}"} if stay else {})})

    win = find_window(opened, app, int(named[1]), pid, rec)
    if win is None:
        return leave("never_opened", f"{app_name} opened as {d['pane_id']} but no window of its own (program id {pid}) was on the desktop within {OPEN_WAIT_S:g} s",
                     d["pane_id"])
    pane_id = f"desktop:{win['handle']}"
    listed = any(p.get("pane_id") == pane_id for p in app_panes(panes(), app_id))  # Kheira's own list; the request does not depend on it
    rec("window", window=win, named=d["pane_id"], pane_listed=listed)

    # 4. a clean place to work. Notepad: Windows brings the owner's old tabs back on every start, so the run works in a tab of its own and touches no other
    if app == "notepad":
        mine_tab, why = new_tab(win)
        rec("newtab", tab=mine_tab, why=why)
        if not mine_tab:
            return leave("not_blank", f"a new empty Notepad tab could not be proven ({why}); nothing was typed and nothing was asked", pane_id, pane_listed=listed)
    if app == "calculator":
        ok, lines = remote_uia("blank", win)
        rec("blank", ok=ok, lines=lines)
        if not ok:
            return leave("not_blank", f"{app_name} could not be made blank ({' | '.join(lines)[:200] or 'no answer'}); nothing was asked", pane_id, pane_listed=listed)
        ok, lines = remote_uia("read", win)
        rec("read_blank", ok=ok, lines=lines)
        if not ok:
            return leave("not_blank", f"{app_name} could not be read to check that it is blank ({' | '.join(lines)[:200] or 'no answer'}); nothing was asked",
                         pane_id, pane_listed=listed)
        held = holds_text(app, lines)
        if held:
            return leave("not_blank", f'{app_name} is not blank after the blank step, it still holds "{held[0][:80]}"; nothing was asked', pane_id, pane_listed=listed)

    view_before = settled_view(win) if any("view changed" in x for x in row["expect"]) else None

    # 5. ask the Overlord chat, in the page's own session
    _, d0 = call(base, "GET", ASSIST_GET, timeout=20)
    seen_msgs = {m.get("msg_id") for m in (d0.get("messages") or [])} if isinstance(d0, dict) else set()
    pre_msgs = set(seen_msgs)
    save = analyse.saved_file(row)
    steps, seen_steps = [], set()
    result = {}

    def take_steps(d):
        """The chat's step lines not seen before."""
        for x in d.get("steps") or [] if isinstance(d, dict) else []:
            k = (x.get("at"), x.get("kind"), x.get("text"))
            if k not in seen_steps:
                seen_steps.add(k)
                yield x

    old_steps = len(list(take_steps(d0)))  # an earlier turn's steps prove nothing about this one

    def send():
        rec("send", text=text)
        result["r"] = call(base, "POST", "/mission/api/assist", {"screen": "operate", "text": text}, timeout=3600)
        rec("post_returned", status=result["r"][0], resp=result["r"][1])

    th = threading.Thread(target=send, daemon=True)
    th.start()
    t0 = time.time()
    handled, asks, new_msgs, unseen = set(), [], [], False
    last_n, last_change, mine, shown, stopped = -1, time.time(), False, False, False
    while th.is_alive():
        time.sleep(POLL_S)
        st, d = call(base, "GET", ASSIST_GET, timeout=20)
        if st != 200:
            rec("poll_err", status=st, resp=d)
            continue
        for s in take_steps(d):
            steps.append(s)
            rec("step", step=s)
        msgs = d.get("messages") or []
        for m in msgs:
            if m.get("msg_id") in seen_msgs:
                continue
            seen_msgs.add(m.get("msg_id"))
            new_msgs.append(m)
            rec("msg", msg=m)
        owners = [m for m in msgs if m.get("role") == "owner"]
        mine = bool(owners) and owners[-1].get("text") == text and owners[-1].get("msg_id") not in pre_msgs
        shown = shown or mine
        for m in msgs:
            ap = m.get("approval")
            if not isinstance(ap, dict) or ap.get("state") != "pending" or m.get("msg_id") in pre_msgs or m.get("msg_id") in handled:
                continue
            handled.add(m.get("msg_id"))
            ask_text = f"{m.get('text') or ''} {ap.get('summary') or ''}".strip()
            kind = classify_ask(ask_text)
            yes, why, blind = save_answer(ask_text, scratch, win, bool(save))
            unseen = unseen or blind
            answer = "approve" if yes else "deny"
            st_a, resp_a = call(base, "POST", "/mission/api/assist/approval", {"request_id": ap.get("request_id"), "decision": answer})
            asks.append({"kind": kind, "text": ask_text, "answer": answer, "post_status": st_a, **({"why": why} if why else {})})
            rec("ask", ask_kind=kind, text=ask_text, answer=answer, why=why, status=st_a, resp=resp_a)
        if len(seen_steps) + len(seen_msgs) != last_n:
            last_n, last_change = len(seen_steps) + len(seen_msgs), time.time()
        if not stopped and mine and time.time() - last_change > SILENT_S:
            stopped = True
            rec("pressing_stop", silent_s=round(time.time() - last_change, 1))
            st2, d2 = call(base, "POST", "/mission/api/assist/command", {"command": "stop", "text": ""})
            rec("stop_resp", status=st2, resp=d2)
    th.join(timeout=30)
    secs = round(time.time() - t0, 1)
    st, resp = result.get("r", (0, {"error": "no answer"}))
    _, d1 = call(base, "GET", ASSIST_GET, timeout=20)
    for m in (d1.get("messages") or []) if isinstance(d1, dict) else []:
        if m.get("msg_id") not in seen_msgs:
            seen_msgs.add(m.get("msg_id"))
            new_msgs.append(m)
            rec("msg", msg=m)
    for s in take_steps(d1):
        steps.append(s)
        rec("step", step=s)

    # 6. the app's final text, read back from the window itself; then the window this run opened is closed
    now = [w for w in app_windows(remote_windows() or [], app) if w["pid"] == pid and w["class"] not in DIALOG_CLASSES]
    seen = win
    if now and win["proc"].lower() != SHARED_HOST and not any(same_window(w, win) for w in now):
        seen = now[0]  # another window of the same program took over during the turn: it is read, but it may be the owner's, so it is never closed
        rec("window_replaced", was=win, now=seen)
    keep = [scratch + f"\\{label}.png"] if app == "earth" and scratch else []
    ok, look = remote_uia("read", seen, *keep)
    rec("read", ok=ok, lines=look)
    if not ok:
        look = []
    elif mine_tab and first_match(TAB_RE, look) != mine_tab:
        look, extra["look_note"] = [], "the Notepad tab in front is not the one this run made, so it is not read as the result"
    view = first_match(VIEW_RE, look)
    if view_before and view and view != view_before:
        look.append("view changed")
    if ok and keep and _remote("get", keep[0], os.path.join(out_dir, f"{label}.png"))[0] == 0:
        extra["picture"] = f"{label}.png"
    stay = ([] if seen is win else [seen]) + close_all()
    if unseen and not save:
        extra["save_note"] = save_note(None, None, None)
    if save:
        name = save[1]
        there = remote_exists(scratch + "\\" + name)
        if unseen:
            extra["save_note"] = save_note(name, scratch + "\\" + name, there)
        extra["files"] = {name: there}
        if there:
            local = os.path.join(out_dir, name)
            got = _remote("get", scratch + "\\" + name, local)
            extra["file_content"] = {name: read_saved(local) if got[0] == 0 else {"error": " | ".join(got[1])[:200]}}
        rec("file", files=extra["files"], content=extra.get("file_content"))
    status = "stopped" if stopped else ("failed" if st != 200 else None)
    rec("end", secs=secs, steps=len(seen_steps) - old_steps, post_status=st, left_open=[w["handle"] for w in stay])
    return finish(status, f"the chat answered {st}: {_message(resp)}" if st != 200 and not stopped else "", pane_id=pane_id,
                  resp=resp if st == 200 else {}, msgs=new_msgs, asks=asks, secs=secs, stopped=stopped, look=look,
                  extra={**extra, "steps": [{k: x[k] for k in ("kind", "text", "ok") if k in x} for x in steps], "read_back_ok": ok, "chat_turn": st == 200 or shown, "pane_listed": listed,
                         **({"left_open": f"desktop:{stay[0]['handle']}"} if stay else {})})


# ---- v1.4.0 cu31: open-app naming-form checklist (nf01-nf34 + Paint nf35-nf37) ----
# Source: docs/v1.4.0/cu28-open-app-names-diagnose.md '## Live checklist'
NF_ROWS = [
    {"id": "nf01", "form": "plain name", "typed": "Blender", "app": "blender", "expected_status": 200, "expect_words": [], "note": "200, Blender window (today 502 b01)"},
    {"id": "nf02", "form": "exact Start menu name", "typed": "Blender 5.3", "app": "blender", "expected_status": 200, "expect_words": [], "note": "200 (today 502 n01)"},
    {"id": "nf03", "form": "name with a version it does not have", "typed": "Blender 5.3.1", "app": "blender", "expected_status": 200, "expect_words": [], "note": "200 owner (today 502 n18)"},
    {"id": "nf04", "form": "stale name", "typed": "Blender 3.5", "app": "blender", "expected_status": 502, "expect_words": ["not installed"], "note": "502 plain 'Blender 3.5 is not installed on this machine' and NO start"},
    {"id": "nf05", "form": "exe file name", "typed": "blender.exe", "app": "blender", "expected_status": 200, "expect_words": [], "note": "200 (today 502 n02)"},
    {"id": "nf06", "form": "exe file name", "typed": "blender-launcher.exe", "app": "blender", "expected_status": 200, "expect_words": [], "note": "200 (today 502 n03)"},
    {"id": "nf07", "form": "exe file name", "typed": "excel.exe", "app": "excel", "expected_status": 200, "expect_words": [], "note": "200 (today 502 n10)"},
    {"id": "nf08", "form": "exe file name", "typed": "googleearth.exe", "app": "earth", "expected_status": 200, "expect_words": [], "note": "200 (today 502 n12)"},
    {"id": "nf09", "form": "exe file name", "typed": "notepad.exe", "app": "notepad", "expected_status": 200, "expect_words": [], "note": "200 (keep, p02)"},
    {"id": "nf10", "form": "full path, spaces, NO quotes, backslash", "typed": r"C:\Program Files\Blender Foundation\Blender 5.3\blender.exe", "app": "blender", "expected_status": 200, "expect_words": [], "note": "200 (today 502 n08)"},
    {"id": "nf11", "form": "full path, spaces, NO quotes, forward slash", "typed": "C:/Program Files/Blender Foundation/Blender 5.3/blender.exe", "app": "blender", "expected_status": 200, "expect_words": [], "note": "200 (today 502 n07)"},
    {"id": "nf12", "form": "full path, spaces, quotes", "typed": r'"C:\Program Files\Blender Foundation\Blender 5.3\blender.exe"', "app": "blender", "expected_status": 200, "expect_words": [], "note": "200 (keep, l01)"},
    {"id": "nf13", "form": "full path, quotes, forward slash", "typed": '"C:/Program Files/Blender Foundation/Blender 5.3/blender.exe"', "app": "blender", "expected_status": 200, "expect_words": [], "note": "200 (keep, l03)"},
    {"id": "nf14", "form": "full path to the launcher", "typed": r'"C:\Program Files\Blender Foundation\Blender 5.3\blender-launcher.exe"', "app": "blender", "expected_status": 200, "expect_words": [], "note": "200 (keep, l02)"},
    {"id": "nf15", "form": "full path, no space, no quotes", "typed": r"C:\Windows\System32\notepad.exe", "app": "notepad", "expected_status": 200, "expect_words": [], "note": "200 (keep, p03)"},
    {"id": "nf16", "form": "full path, quotes", "typed": r'"C:\Windows\System32\notepad.exe"', "app": "notepad", "expected_status": 200, "expect_words": [], "note": "200 (keep, p04)"},
    {"id": "nf17", "form": "full path of a program that is gone", "typed": r'"C:\Program Files\Blender Foundation\Blender 3.5\blender.exe"', "app": None, "expected_status": 502, "expect_words": ["not on this machine"], "note": "502 'is not on this machine' (keep, n15)"},
    {"id": "nf18", "form": "full path of a Store app stub", "typed": r'"C:\Windows\System32\calc.exe"', "app": "calculator", "expected_status": 200, "expect_words": [], "note": "200, Calculator window (today 502 c03)"},
    {"id": "nf19", "form": "full path, quotes", "typed": r'"C:\Program Files\Microsoft Office\Root\Office16\EXCEL.EXE"', "app": "excel", "expected_status": 200, "expect_words": [], "note": "200 (keep, x02)"},
    {"id": "nf20", "form": "full path, quotes", "typed": r'"C:\Program Files\Google\Google Earth Pro\client\googleearth.exe"', "app": "earth", "expected_status": 200, "expect_words": [], "note": "200 (keep, e04)"},
    {"id": "nf21", "form": "path to a shortcut file", "typed": r'"C:\ProgramData\Microsoft\Windows\Start Menu\Programs\Blend for Visual Studio 2022.lnk"', "app": None, "expected_status": 502, "expect_words": ["must be a .exe file"], "note": "502 (keep, n16)"},
    {"id": "nf22", "form": "plain built-in", "typed": "Notepad", "app": "notepad", "expected_status": 200, "expect_words": [], "note": "200 (keep, p01)"},
    {"id": "nf23", "form": "plain built-in", "typed": "Calculator", "app": "calculator", "expected_status": 200, "expect_words": [], "note": "200 (keep, c01)"},
    {"id": "nf24", "form": "exact name", "typed": "Google Earth Pro", "app": "earth", "expected_status": 200, "expect_words": [], "note": "200 (keep, e01)"},
    {"id": "nf25", "form": "starts with", "typed": "Google Earth", "app": "earth", "expected_status": 200, "expect_words": [], "note": "200 (keep, e02)"},
    {"id": "nf26", "form": "contains", "typed": "earth", "app": "earth", "expected_status": 200, "expect_words": [], "note": "200 (keep, e03)"},
    {"id": "nf27", "form": "exact name", "typed": "Excel", "app": "excel", "expected_status": 200, "expect_words": [], "note": "200 (keep, x01)"},
    {"id": "nf28", "form": "long product name", "typed": "Microsoft Excel", "app": "excel", "expected_status": 200, "expect_words": [], "note": "200 or 'closest: Excel' owner (today 502 n11)"},
    {"id": "nf29", "form": "two matches", "typed": "Blend", "app": None, "expected_status": 502, "expect_words": ["More than one app fits"], "note": "502 naming the two real ones (no stale Blender 3.5)"},
    {"id": "nf30", "form": "no match", "typed": "zzqx", "app": None, "expected_status": 502, "expect_words": ["found no app called"], "note": "502 not found + 5 closest (n05)"},
    {"id": "nf31", "form": "refused", "typed": "cmd", "app": None, "expected_status": 502, "expect_words": ["does not start"], "note": "502 refused (n13)"},
    {"id": "nf32", "form": "empty", "typed": "", "app": None, "expected_status": 400, "expect_words": [], "note": "400 (n06)"},
    {"id": "nf33", "form": "relative path", "typed": r"Blender Foundation\Blender 5.3\blender.exe", "app": None, "expected_status": 502, "expect_words": ["plain words only"], "note": "502 plain words only (n09)"},
    {"id": "nf34", "form": "shell asks a question instead of starting", "typed": "Blender 3.5", "app": "blender", "expected_status": 502, "expect_words": ["Problem with Shortcut"], "note": "Kheira reports dialog text, never 'administrator rights'"},
    # Three additional Paint rows requested by cu31:
    {"id": "nf35", "form": "Paint plain name", "typed": "Paint", "app": "paint", "expected_status": 200, "expect_words": [], "note": "200 Paint window"},
    {"id": "nf36", "form": "Paint exe file name", "typed": "mspaint.exe", "app": "paint", "expected_status": 200, "expect_words": [], "note": "200 Paint window"},
    {"id": "nf37", "form": "Paint full path", "typed": r'"C:\Windows\System32\mspaint.exe"', "app": "paint", "expected_status": 200, "expect_words": [], "note": "200 Paint window"},
]


def force_close_nf(app):
    """Force-close the app before/after an nf row (owner rule). Uses remote.sh for the 5 known apps and SSH taskkill for blender."""
    if not app:
        return None
    if app in ("notepad", "calculator", "excel", "earth", "paint"):
        rc, out = _remote("forceclose", app, timeout=30)
        return {"app": app, "rc": rc, "out": out}
    host = os.environ.get("REGRESS_SSH_HOST", "")
    if not host:
        return {"app": app, "rc": -1, "out": "REGRESS_SSH_HOST unset"}
    p = subprocess.run(["ssh", host, "powershell", "-NoProfile", "-Command",
                        f"Stop-Process -Name {app} -Force -ErrorAction SilentlyContinue; 'ok'"],
                       capture_output=True, text=True, timeout=30)
    return {"app": app, "rc": p.returncode, "out": (p.stdout + p.stderr).strip()}


_LAST_LIST_PIDS_ERR = ""


def list_pids_nf():
    """Return the set of currently running PIDs on the Windows node via SSH, or None if unavailable."""
    global _LAST_LIST_PIDS_ERR
    host = os.environ.get("REGRESS_SSH_HOST", "")
    if not host:
        _LAST_LIST_PIDS_ERR = "REGRESS_SSH_HOST unset"
        return None
    p = subprocess.run(
        ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", host,
         'powershell -NoProfile -Command "Get-Process | Select-Object -ExpandProperty Id"'],
        capture_output=True, text=True, timeout=30
    )
    if p.returncode != 0:
        _LAST_LIST_PIDS_ERR = f"rc={p.returncode}: {(p.stdout + p.stderr).strip()}"
        return None
    pids = set()
    for line in p.stdout.splitlines():
        line = line.strip()
        if line.isdigit():
            pids.add(int(line))
    if not pids:
        _LAST_LIST_PIDS_ERR = f"rc=0 but no PIDs parsed: {(p.stdout + p.stderr).strip()[:200]}"
        return None
    _LAST_LIST_PIDS_ERR = ""
    return pids


def run_nf(base, out_dir, only=None):
    """Run nf01-nf37 open-app naming-form checks directly against OPEN_APP, reporting PASS/FAIL with the raw reply."""
    os.makedirs(out_dir, exist_ok=True)
    machine = os.environ.get("REGRESS_MACHINE", "overlord")
    wanted = set(only) if only else None
    rows = [r for r in NF_ROWS if wanted is None or r["id"] in wanted]
    if not rows:
        print("STOP: no nf rows matched")
        return 2
    results = []
    passed = 0
    failed = 0
    stopped = False
    for row in rows:
        before = force_close_nf(row["app"])
        if before is not None and before["rc"] != 0:
            failed += 1
            entry = {
                "id": row["id"],
                "form": row["form"],
                "typed": row["typed"],
                "app": row["app"],
                "expected_status": row["expected_status"],
                "expect_words": row["expect_words"],
                "actual_status": None,
                "missing_words": [],
                "verdict": "FAIL",
                "secs": 0.0,
                "raw_reply": None,
                "note": row["note"],
                "forceclose_before": before,
                "forceclose_after": None,
                "pid_before": None,
                "pid_after": None,
                "reused_pid": False,
                "stop_reason": f"forceclose_before failed rc={before['rc']}: {before['out']}",
            }
            results.append(entry)
            with open(os.path.join(out_dir, f"{row['id']}.json"), "w", encoding="utf-8") as fh:
                json.dump(entry, fh, indent=2, ensure_ascii=False)
            print(f"{row['id']}\tFAIL\tforceclose_before rc={before['rc']}\t{before['out']}")
            print(f"STOP: force-close before {row['id']} ({row['app']}) failed")
            stopped = True
            break
        pids_before = list_pids_nf() if row["app"] else None
        pid_err = _LAST_LIST_PIDS_ERR if (row["app"] and pids_before is None) else ""
        t0 = time.monotonic()
        st, resp = call(base, "POST", OPEN_APP, {"node_id": machine, "desktop_app": row["typed"]}, timeout=90)
        secs = round(time.monotonic() - t0, 2)
        after = force_close_nf(row["app"])
        raw_text = json.dumps(resp, ensure_ascii=False)
        pid_after = resp.get("window", {}).get("pid") if isinstance(resp, dict) and isinstance(resp.get("window"), dict) else None
        window_proc = str(resp.get("window", {}).get("process") or "") if isinstance(resp, dict) and isinstance(resp.get("window"), dict) else ""
        # Store apps (e.g. Calculator) are hosted by ApplicationFrameHost, which may already be running before the row.
        is_store_host = window_proc.lower() in ("applicationframehost", "applicationframehost.exe")
        reused_pid = bool(not is_store_host and st == 200 and row["app"] and pid_after is not None and pids_before is not None and pid_after in pids_before)
        pid_guard_failed = False
        if row["app"]:
            if pids_before is None:
                pid_guard_failed = True
                if not pid_err:
                    pid_err = "pid_before snapshot is None"
            elif st == 200 and pid_after is None:
                pid_guard_failed = True
                pid_err = "200 response missing window.pid"
        ok_status = (st == row["expected_status"])
        missing_words = [w for w in row["expect_words"] if w.lower() not in raw_text.lower()]
        after_failed = (after is not None and after["rc"] != 0)
        stop_reason = None
        if after_failed:
            stop_reason = f"forceclose_after failed rc={after['rc']}: {after['out']}"
        elif reused_pid:
            stop_reason = None
        verdict = "PASS" if (ok_status and not missing_words and not after_failed and not reused_pid and not pid_guard_failed) else "FAIL"
        if verdict == "PASS":
            passed += 1
        else:
            failed += 1
        entry = {
            "id": row["id"],
            "form": row["form"],
            "typed": row["typed"],
            "app": row["app"],
            "expected_status": row["expected_status"],
            "expect_words": row["expect_words"],
            "actual_status": st,
            "missing_words": missing_words,
            "verdict": verdict,
            "secs": secs,
            "raw_reply": resp,
            "note": row["note"],
            "forceclose_before": before,
            "forceclose_after": after,
            "pid_before_count": len(pids_before) if pids_before is not None else None,
            "pid_after": pid_after,
            "reused_pid": reused_pid,
            "pid_guard_failed": pid_guard_failed,
            "pid_error": pid_err or None,
            "stop_reason": stop_reason,
        }
        results.append(entry)
        with open(os.path.join(out_dir, f"{row['id']}.json"), "w", encoding="utf-8") as fh:
            json.dump(entry, fh, indent=2, ensure_ascii=False)
        extra = ""
        if reused_pid:
            extra = f"\tREUSED_PID={pid_after}"
        elif pid_guard_failed:
            extra = f"\tPID_GUARD_FAIL={pid_err}"
        elif after_failed:
            extra = f"\tforceclose_after rc={after['rc']}"
        print(f"{row['id']}\t{verdict}\texp={row['expected_status']}\tgot={st}\t{secs}s\t{row['typed']!r}{extra}\t{raw_text[:180]}")
        if after_failed:
            print(f"STOP: force-close after {row['id']} ({row['app']}) failed: {after['out']}")
            stopped = True
            break
    summary = {"passed": passed, "failed": failed, "total": len(results), "stopped": stopped, "rows": results}
    with open(os.path.join(out_dir, "nf-summary.json"), "w", encoding="utf-8") as fh:
        json.dump(summary, fh, indent=2, ensure_ascii=False)
    print(f"NF SUMMARY: {passed} PASS, {failed} FAIL, {len(results)} total" + (" (STOPPED)" if stopped else ""))
    return 0 if (failed == 0 and not stopped) else 1


if __name__ == "__main__":
    a = sys.argv[1:]
    if len(a) == 3 and a[0] == "preflight":
        sys.exit(preflight(a[1], a[2]))
    if len(a) == 2 and a[0] == "leftcheck":
        sys.exit(leftcheck(a[1]))
    if len(a) >= 4 and a[0] == "notrun":
        sys.exit(not_run(a[1], a[2], a[3:]))
    if len(a) in (4, 5) and a[0] == "run":
        sys.exit(run(a[1], a[2], a[3], a[4] if len(a) == 5 else None))
    if len(a) >= 3 and a[0] == "nf":
        only = None
        if len(a) == 5 and a[3] == "--only":
            only = [x.strip() for x in a[4].split(",") if x.strip()]
        sys.exit(run_nf(a[1], a[2], only))
    print(__doc__)
    sys.exit(2)
