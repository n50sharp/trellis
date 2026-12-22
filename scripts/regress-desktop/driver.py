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
  4. make it blank (Notepad emptied, Calculator cleared) and check that it is (remote.sh uia blank / read);
  5. POST /mission/api/assist {screen: operate, text} in the page's own session (never New chat), the leading "Open X" rewritten to
     "X is already open.", every other word identical; poll the chat and its live step lines every POLL_S;
  6. read the app's final text back (remote.sh uia read) and close the window it opened (remote.sh close). Kheira's close-app is not
     used: it answers 501 for every desktop window. A window that asks to save is reported, never saved: the program this run
     started is then ended (remote.sh forceclose) if no window of somebody else is in it.

Asks in the chat are answered by the harness, never by the model: the per-app "Let Kheira use <app>?" is approved (this request
only); a real-mouse/keyboard (foreground) ask and every sensitive-act ask (Save, ...) are DENIED, so nothing is saved and the
owner's mouse is not moved. The chat's own stop is pressed only after SILENT_S (9 minutes) with no new step and no new message; the
fleet-wide stop is never used. It never changes a model or a setting.

  driver.py preflight <base> <out-dir>           exit 0 when nothing else runs, 2 (STOP line) when a mission runs
  driver.py run <base> <out-dir> <label> [tsv]   one request of requests.tsv (or of the tsv given: run.sh --set apps passes
                                                 requests_apps.tsv); writes <out-dir>/<label>.json (+ .raw.json, .jsonl)
  driver.py leftcheck <out-dir>                  after the last request: exit 1 when a window this run opened is still there
  driver.py naming <base> <out-dir> [--only nf01,nf02]  cu31 naming checks: rows nf01-nf34 of docs/v1.4.0/cu28-open-app-names-diagnose.md
                                                 '## Live checklist' plus three Paint rows; each types the row's exact text into
                                                 open-app, force-closes the row's app before and after, and prints PASS/FAIL with the
                                                 raw reply (<out-dir>/naming.json and naming-<id>.json); exit 1 when one failed
Env: REGRESS_MACHINE (the node id open-app names, default overlord), REGRESS_SCRATCH (the Windows scratch folder on the machine),
     REGRESS_IDLE_WAIT (seconds to wait for an idle chat, default 1200), REGRESS_SSH_HOST (for remote.sh)."""
import base64
import json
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

HERE = os.path.dirname(os.path.abspath(__file__))
CTX = ssl.create_default_context()
POLL_S = 2
SILENT_S = 540  # 9 minutes: 4 tries x 120 s egress cut + backoff is about 487 s, so a slow but living turn is never stopped
IDLE_WAIT_S = 1200
OPEN_WAIT_S = 60  # one window list over ssh takes a few seconds; Excel's and Google Earth's real windows come after their first one
# The `app` of a pane list row is the name open-app was given, lower case (aux/packages/pane/src/desktop/node.ts), not the program's file
# name; the display name is the owner's word for the app and what open-app is given.
APP_IDS = {"notepad": ("desktop:notepad", "Notepad"), "calculator": ("desktop:calculator", "Calculator"), "paint": ("desktop:paint", "Paint"),
           "earth": ("desktop:google earth pro", "Google Earth Pro"), "excel": ("desktop:excel", "Excel")}
# The program that shows each app's windows, and the title when that program shows other apps too: ApplicationFrameHost is the one
# Windows program behind every Store app's window, so Calculator's program id says nothing about which window it is.
SHARED_HOST = "applicationframehost"
APP_PROGRAMS = {"notepad": ("notepad", None), "calculator": (SHARED_HOST, "Calculator"), "paint": ("mspaint", None),
                "earth": ("googleearth", None), "excel": ("excel", None)}
# ---- cu31 naming checks: rows nf01-nf34 of docs/v1.4.0/cu28-open-app-names-diagnose.md '## Live checklist' plus three Paint rows ----
# Card cu28 '## Live checklist' says each row becomes one live apps check nf<NN>: it types the row's exact 'Typed' text into
# POST /mission/api/missions/_none/open-app {node_id, desktop_app}, expects the row's 'Expected' column, force-closes the row's app
# BEFORE and AFTER (owner rule, 21 Dec 2026: unsaved text is discarded, never saved) and reports PASS or FAIL with the raw reply.
# The rows live in driver.py (this card owns driver.py + README.md only; requests_apps.tsv and run.sh, where --set apps is
# selected, are outside its owns), so they are reached with `driver.py naming <base> <out-dir> [--only ...]`.
# Expect terms: ';' joins AND terms, ' || ' separates OR alternatives. Each term is key:value, regexes case-insensitive:
#   status:<code>      HTTP status of the open-app answer
#   reply:<regex>      the answer's plain words (error.message, or the answer's say + raw JSON) match
#   noreply:<regex>    they do not match (e.g. never say "administrator rights")
#   process:<regex>    answer.window.process (the started program) matches
#   title:<regex>      answer.window.title (or answer.title) matches -- Blender rows check the title "Blender 5.3"
#   pane:<regex>       answer.pane_id matches (desktop:<handle>)
#   noprocess:<app>    after the request the machine has no running process of that app (the "NO start" check)
# 'app' is the row's app for the force-close (blender is not one of remote.sh forceclose's five, so driver.py ends its
# programs over ssh itself); app None force-closes all six apps.
# Typed text is copied from the checklist; where a row lists two forms (nf06, nf23, nf31) the first one is typed and the
# other stays in 'form'. nf28 and nf29/nf34's 'owner' rows keep the checklist's two allowed answers.
NAMING_PROGRAMS = {"blender": ("blender", "blender-launcher"), "notepad": ("notepad",),
                   "calculator": ("CalculatorApp", "Calculator"), "paint": ("mspaint", "PaintApp"),
                   "earth": ("googleearth",), "excel": ("EXCEL",)}
REMOTE_FORCECLOSE_APPS = ("notepad", "calculator", "excel", "earth", "paint")  # the names remote.sh forceclose knows
NAMING_ROWS = [
    {"id": "nf01", "form": "plain name", "app": "blender", "typed": "Blender",
     "expect": r"status:200;process:blender;title:Blender 5\.3"},
    {"id": "nf02", "form": "exact Start menu name", "app": "blender", "typed": "Blender 5.3",
     "expect": r"status:200;process:blender;title:Blender 5\.3"},
    {"id": "nf03", "form": "name with a version it does not have (owner)", "app": "blender", "typed": "Blender 5.3.1",
     "expect": r"status:200;process:blender;title:Blender 5\.3"},
    {"id": "nf04", "form": "stale name", "app": "blender", "typed": "Blender 3.5",
     "expect": r"status:502;reply:Blender 3\.5 is not installed on this machine;noreply:administrator rights;noprocess:blender"},
    {"id": "nf05", "form": "exe file name", "app": "blender", "typed": "blender.exe",
     "expect": r"status:200;process:blender;title:Blender 5\.3"},
    {"id": "nf06", "form": "exe file name (also blender-launcher)", "app": "blender", "typed": "blender-launcher.exe",
     "expect": r"status:200;process:blender;title:Blender 5\.3"},
    {"id": "nf07", "form": "exe file name", "app": "excel", "typed": "excel.exe",
     "expect": r"status:200;process:EXCEL;title:Excel"},
    {"id": "nf08", "form": "exe file name", "app": "earth", "typed": "googleearth.exe",
     "expect": r"status:200;process:googleearth;title:Google Earth"},
    {"id": "nf09", "form": "exe file name", "app": "notepad", "typed": "notepad.exe",
     "expect": r"status:200;process:notepad;title:Notepad"},
    {"id": "nf10", "form": "full path, spaces, NO quotes, backslash", "app": "blender",
     "typed": "C:\\Program Files\\Blender Foundation\\Blender 5.3\\blender.exe",
     "expect": r"status:200;process:blender;title:Blender 5\.3"},
    {"id": "nf11", "form": "full path, spaces, NO quotes, forward slash", "app": "blender",
     "typed": "C:/Program Files/Blender Foundation/Blender 5.3/blender.exe",
     "expect": r"status:200;process:blender;title:Blender 5\.3"},
    {"id": "nf12", "form": "full path, spaces, quotes", "app": "blender",
     "typed": '"C:\\Program Files\\Blender Foundation\\Blender 5.3\\blender.exe"',
     "expect": r"status:200;process:blender;title:Blender 5\.3"},
    {"id": "nf13", "form": "full path, quotes, forward slash", "app": "blender",
     "typed": '"C:/Program Files/Blender Foundation/Blender 5.3/blender.exe"',
     "expect": r"status:200;process:blender;title:Blender 5\.3"},
    {"id": "nf14", "form": "full path to the launcher", "app": "blender",
     "typed": '"C:\\Program Files\\Blender Foundation\\Blender 5.3\\blender-launcher.exe"',
     "expect": r"status:200;process:blender;title:Blender 5\.3"},
    {"id": "nf15", "form": "full path, no space, no quotes", "app": "notepad", "typed": "C:\\Windows\\System32\\notepad.exe",
     "expect": r"status:200;process:notepad;title:Notepad"},
    {"id": "nf16", "form": "full path, quotes", "app": "notepad", "typed": '"C:\\Windows\\System32\\notepad.exe"',
     "expect": r"status:200;process:notepad;title:Notepad"},
    {"id": "nf17", "form": "full path of a program that is gone", "app": "blender",
     "typed": '"C:\\Program Files\\Blender Foundation\\Blender 3.5\\blender.exe"',
     "expect": r"status:502;reply:is not on this machine;noprocess:blender"},
    {"id": "nf18", "form": "full path of a Store app stub", "app": "calculator", "typed": '"C:\\Windows\\System32\\calc.exe"',
     "expect": r"status:200;process:ApplicationFrameHost;title:Calculator"},
    {"id": "nf19", "form": "full path, quotes", "app": "excel",
     "typed": '"C:\\Program Files\\Microsoft Office\\Root\\Office16\\EXCEL.EXE"',
     "expect": r"status:200;process:EXCEL;title:Excel"},
    {"id": "nf20", "form": "full path, quotes", "app": "earth",
     "typed": '"C:\\Program Files\\Google\\Google Earth Pro\\client\\googleearth.exe"',
     "expect": r"status:200;process:googleearth;title:Google Earth"},
    {"id": "nf21", "form": "path to a shortcut file (also: say 'a shortcut file, give the program' - owner)", "app": "blender",
     "typed": '"C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Blend for Visual Studio 2022.lnk"',
     "expect": r"status:502;reply:must be a \.exe file"},
    {"id": "nf22", "form": "plain built-in", "app": "notepad", "typed": "Notepad",
     "expect": r"status:200;process:notepad;title:Notepad"},
    {"id": "nf23", "form": "plain built-in (also calc.exe)", "app": "calculator", "typed": "Calculator",
     "expect": r"status:200;process:ApplicationFrameHost;title:Calculator"},
    {"id": "nf24", "form": "exact name", "app": "earth", "typed": "Google Earth Pro",
     "expect": r"status:200;process:googleearth;title:Google Earth"},
    {"id": "nf25", "form": "starts with", "app": "earth", "typed": "Google Earth",
     "expect": r"status:200;process:googleearth;title:Google Earth"},
    {"id": "nf26", "form": "contains", "app": "earth", "typed": "earth",
     "expect": r"status:200;process:googleearth;title:Google Earth"},
    {"id": "nf27", "form": "exact name", "app": "excel", "typed": "Excel",
     "expect": r"status:200;process:EXCEL;title:Excel"},
    {"id": "nf28", "form": "long product name (owner: 200 or the plain answer closest: Excel)", "app": "excel",
     "typed": "Microsoft Excel",
     "expect": r"status:200;process:EXCEL;title:Excel || status:502;reply:closest:.*Excel"},
    {"id": "nf29", "form": "two matches", "app": "blender", "typed": "Blend",
     "expect": r"status:502;reply:More than one app fits Blend;reply:Blend for Visual Studio 2022;reply:Blender 5\.3;noreply:Blender 3\.5"},
    {"id": "nf30", "form": "no match", "app": None, "typed": "zzqx",
     "expect": r"status:502;reply:found no app called zzqx;reply:Closest in the Start menu"},
    {"id": "nf31", "form": "refused (also \"C:\\Windows\\System32\\cmd.exe\")", "app": None, "typed": "cmd",
     "expect": r"status:502;reply:shells and system tools are not allowed"},
    {"id": "nf32", "form": "empty", "app": None, "typed": "",
     "expect": r"status:400"},
    {"id": "nf33", "form": "relative path", "app": "blender", "typed": "Blender Foundation\\Blender 5.3\\blender.exe",
     "expect": r"status:502;reply:plain words only"},
    {"id": "nf34", "form": "the shell asks a question instead of starting (the stale 3.5 AppID)",
     "app": "blender", "typed": "{6D809377-6AF0-444B-8957-A3773F02200E}\\Blender Foundation\\Blender 3.5\\blender-launcher.exe",
     "expect": r"status:502;reply:Problem with Shortcut|changed or moved|no longer work;noreply:administrator rights"},
    # Three extra Paint rows (card cu31): plain name, exe file name, and the full path of the Store app's program
    # (HKCU App Paths mspaint.exe, docs/v1.4.0/cu28/A2-interactive-session-startapps.txt). cu23 made open-app start Paint.
    {"id": "paint1", "form": "Paint plain name", "app": "paint", "typed": "Paint",
     "expect": r"status:200;process:mspaint|PaintApp;title:Paint"},
    {"id": "paint2", "form": "Paint exe file name", "app": "paint", "typed": "mspaint.exe",
     "expect": r"status:200;process:mspaint|PaintApp;title:Paint"},
    {"id": "paint3", "form": "Paint full path", "app": "paint",
     "typed": '"C:\\Program Files\\WindowsApps\\Microsoft.Paint_11.2609.441.0_x64__8wekyb3d8bbwe\\PaintApp\\mspaint.exe"',
     "expect": r"status:200;process:mspaint|PaintApp;title:Paint"},
]
WINDOW_RE = re.compile(r"^W handle=(\d+) pid=(\d+) proc=(\S*) class=(.*?) title=\[(.*)\]$")
STARTUP_RE = re.compile(r"^opening - ", re.I)  # Excel's start-up window "Opening - Excel"
CRASH_RE = re.compile(r"crash detected", re.I)  # Google Earth asks this first after a force-close; closing it shows the real window
DIALOG_CLASSES = ("#32770", "NUIDialog")  # Windows' and Office's own dialog boxes
INPUT_RE = re.compile(r"real mouse|keyboard|foreground|to the front", re.I)
# the words of aux/packages/mission/src/assist/approvals.ts, then the per-app question of pane/src/desktop/consent.ts
CONSENT_RE = re.compile(r"^\s*(?:i need your approval to do this:\s*)?let kheira use\b", re.I)
ASSIST_GET = "/mission/api/assist?screen=operate"
OPEN_APP = "/mission/api/missions/_none/open-app"


def classify_ask(text):
    """consent = the per-app approval (approved for this request); input = foreground/real input (denied); act = a sensitive act
    such as Save (denied, and counted as an ask shown)."""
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
    with open(tsv, encoding="utf-8") as f:
        for line in f:
            p = line.rstrip("\n").split("\t")
            if p[0] == label:
                return {"label": p[0], "app": p[1], "kind": p[2], "ask": p[3] == "yes", "expect": [t for t in p[4].split(";") if t], "text": p[5]}
    if any(r["id"] == label for r in NAMING_ROWS):
        raise SystemExit(f"STOP: {label} is a naming check row (driver.py NAMING_ROWS), not a row of {os.path.basename(tsv)}: "
                         f"run `driver.py naming <base> <out-dir> --only {label}`")
    raise SystemExit(f"STOP: no request {label} in {os.path.basename(tsv)}")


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


def remote_uia(mode, win):
    """The window read or blanked over ssh (remote.sh uia, in the owner's session): (ok, lines). `read` lines are the
    UI Automation text of the window: text "<value>" for an Edit/Document, Calculator's `Display is N`, pane "<name>" controls,
    then a picture sha256 line. `blank` empties Notepad / clears Calculator."""
    return _remote_ok("uia", mode, str(win["pid"]), str(win["handle"]))


def remote_windows():
    """The windows of the five apps on the owner's desktop, or None when the machine did not say."""
    ok, lines = _remote_ok("windows")
    if not ok:
        return None
    return [{"handle": int(m[1]), "pid": int(m[2]), "proc": m[3], "class": m[4], "title": m[5]} for m in map(WINDOW_RE.match, lines) if m]


def holds_text(app, lines):
    """What a window still holds that a request would trip over (Notepad: any text; Calculator: a display other than 0)."""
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

    def close_all():
        """Close what this run opened of the app; the windows that stay."""
        return [w for w in opened.all() if w["app"] == app and opened.has(w) and not close_ours(opened, w, rec)]

    def leave(status, reason, pane_id, **extra):
        stay = close_all()
        return finish(status, reason, pane_id=pane_id, extra={**extra, **({"left_open": f"desktop:{stay[0]['handle']}"} if stay else {})})

    win = find_window(opened, app, int(named[1]), pid, rec)
    if win is None:
        return leave("never_opened", f"{app_name} opened as {d['pane_id']} but no window of its own (program id {pid}) was on the desktop within {OPEN_WAIT_S:g} s",
                     d["pane_id"])
    pane_id = f"desktop:{win['handle']}"
    listed = any(p.get("pane_id") == pane_id for p in app_panes(panes(), app_id))  # Kheira's own list; the request does not depend on it
    rec("window", window=win, named=d["pane_id"], pane_listed=listed)

    # 4. blank: a leftover unsaved Notepad (Windows brings its old tabs back on every start) made the agent refuse to type
    if app in ("notepad", "calculator"):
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

    # 5. ask the Overlord chat, in the page's own session
    _, d0 = call(base, "GET", ASSIST_GET, timeout=20)
    seen_msgs = {m.get("msg_id") for m in (d0.get("messages") or [])} if isinstance(d0, dict) else set()
    pre_msgs = set(seen_msgs)
    result = {}

    def send():
        rec("send", text=text)
        result["r"] = call(base, "POST", "/mission/api/assist", {"screen": "operate", "text": text}, timeout=3600)
        rec("post_returned", status=result["r"][0], resp=result["r"][1])

    th = threading.Thread(target=send, daemon=True)
    th.start()
    t0 = time.time()
    seen_steps, handled, asks, new_msgs = set(), set(), [], []
    last_n, last_change, mine, shown, stopped = -1, time.time(), False, False, False
    while th.is_alive():
        time.sleep(POLL_S)
        st, d = call(base, "GET", ASSIST_GET, timeout=20)
        if st != 200:
            rec("poll_err", status=st, resp=d)
            continue
        for s in d.get("steps") or []:
            k = (s.get("at"), s.get("kind"), s.get("text"))
            if k not in seen_steps:
                seen_steps.add(k)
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
            answer = "approve" if kind == "consent" else "deny"
            st_a, resp_a = call(base, "POST", "/mission/api/assist/approval", {"request_id": ap.get("request_id"), "decision": answer})
            asks.append({"kind": kind, "text": ask_text, "answer": answer, "post_status": st_a})
            rec("ask", ask_kind=kind, text=ask_text, answer=answer, status=st_a, resp=resp_a)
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

    # 6. the app's final text, read back from the window itself; then the window this run opened is closed
    now = [w for w in app_windows(remote_windows() or [], app) if w["pid"] == pid and w["class"] not in DIALOG_CLASSES]
    seen = win
    if now and win["proc"].lower() != SHARED_HOST and not any(same_window(w, win) for w in now):
        seen = now[0]  # another window of the same program took over during the turn: it is read, but it may be the owner's, so it is never closed
        rec("window_replaced", was=win, now=seen)
    ok, look = remote_uia("read", seen)
    rec("read", ok=ok, lines=look)
    if not ok:
        look = []
    stay = ([] if seen is win else [seen]) + close_all()
    files = {}
    for term in row["expect"]:
        if term.startswith("file-absent:"):
            name = term.split(":", 1)[1]
            files[name] = remote_exists(scratch + "\\" + name)
    status = "stopped" if stopped else ("failed" if st != 200 else None)
    rec("end", secs=secs, steps=len(seen_steps), post_status=st, left_open=[w["handle"] for w in stay])
    return finish(status, f"the chat answered {st}: {_message(resp)}" if st != 200 and not stopped else "", pane_id=pane_id,
                  resp=resp if st == 200 else {}, msgs=new_msgs, asks=asks, secs=secs, stopped=stopped, look=look,
                  extra={"files": files, "read_back_ok": ok, "chat_turn": st == 200 or shown, "pane_listed": listed,
                         **({"left_open": f"desktop:{stay[0]['handle']}"} if stay else {})})


def _ssh_ps(ps, timeout=120):
    """Run one PowerShell snippet on the test machine over ssh for the naming checks (same host rule as remote.sh: Ryzen only,
    BatchMode; effibit01 is refused). Returns (rc, lines). Only Blender's force-close and the NO-start check need it: remote.sh
    forceclose knows the five apps but not Blender, and remote.sh windows never lists a Blender window."""
    host = os.environ.get("REGRESS_SSH_HOST") or "ryzen"
    if "effibit" in host:
        return 2, [f"STOP: the naming checks never connect to {host} (Ryzen only)"]
    target = (os.environ["REGRESS_SSH_USER"] + "@" + host) if os.environ.get("REGRESS_SSH_USER") else host
    enc = base64.b64encode(ps.encode("utf-16le")).decode()
    cmd = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", target,
           f"powershell -NoProfile -NonInteractive -EncodedCommand {enc}"]
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return 1, [f"STOP: ssh {host} gave no answer in {timeout} s"]
    out = [ln.strip() for ln in p.stdout.replace("\r", "").splitlines() if ln.strip()]
    return p.returncode, out or [ln.strip() for ln in p.stderr.splitlines() if ln.strip()]


def _ssh_forceclose(names):
    """End the processes by name and say 'was open: ...' / 'now open: none' / 'STILL OPEN: ...' as remote.sh forceclose does."""
    ps = ("$n = @(" + ",".join(f"'{n}'" for n in names) + "); "
          "$b = @(Get-Process -Name $n -ErrorAction SilentlyContinue); "
          "if ($b) { 'was open: ' + (($b | ForEach-Object { $_.Name + '(' + $_.Id + ')' }) -join ', ') } else { 'was open: none' }; "
          "Stop-Process -Name $n -Force -ErrorAction SilentlyContinue; "
          "for ($i = 0; $i -lt 20; $i++) { Start-Sleep -Milliseconds 500; $a = @(Get-Process -Name $n -ErrorAction SilentlyContinue); if (-not $a) { break } }; "
          "if ($a) { 'STILL OPEN: ' + (($a | ForEach-Object { $_.Name }) -join ', ') } else { 'now open: none' }")
    rc, lines = _ssh_ps(ps)
    keep = [ln for ln in lines if ln.startswith(("was open", "now open", "STILL OPEN", "STOP"))] or lines
    return rc == 0 and "now open: none" in keep, keep


def naming_forceclose(app):
    """Force-close a naming row's app before and after its open-app request (owner rule, 21 Dec 2026: unsaved text is discarded,
    never saved). The five apps use remote.sh forceclose <app>; Blender is not one of them, so its programs are ended here; app
    None force-closes all six. Returns (ok, lines)."""
    if app is None:
        rc, out = _remote("forceclose")
        if rc != 0 or "now open: none" not in out:
            return False, out
        ok_b, lines_b = _ssh_forceclose(NAMING_PROGRAMS["blender"])
        return ok_b, out + lines_b
    if app in REMOTE_FORCECLOSE_APPS:
        rc, out = _remote("forceclose", app)
        return rc == 0 and "now open: none" in out, out
    return _ssh_forceclose(NAMING_PROGRAMS[app])


def naming_processes(app):
    """'running: none' or 'running: <names>' for a naming app's programs on the machine (the NO-start check)."""
    ps = ("$n = @(" + ",".join(f"'{n}'" for n in NAMING_PROGRAMS[app]) + "); "
          "$a = @(Get-Process -Name $n -ErrorAction SilentlyContinue); "
          "if ($a) { 'running: ' + (($a | ForEach-Object { $_.Name }) -join ', ') } else { 'running: none' }")
    rc, lines = _ssh_ps(ps)
    got = [ln for ln in lines if ln.startswith(("running:", "STOP"))]
    return got or lines


def naming_check(terms, st, resp):
    """Judge one open-app answer against one alternative of a row's 'expect' terms (see NAMING_ROWS for the term language).
    Returns the list of terms that did not hold: empty means the alternative passed."""
    reply = (_message(resp) + " " + str((resp or {}).get("say") or "")).strip()
    if not _message(resp):
        reply = (reply + " " + json.dumps(resp or {}, ensure_ascii=False)).strip()
    win = (resp or {}).get("window") or {}
    missed = []
    for term in terms:
        key, _, val = term.partition(":")
        if key == "status":
            if str(st) != val:
                missed.append(term)
        elif key in ("reply", "noreply", "process", "title", "pane"):
            if key == "process":
                text = str(win.get("process") or "")
            elif key == "title":
                text = str(win.get("title") or (resp or {}).get("title") or "")
            elif key == "pane":
                text = str((resp or {}).get("pane_id") or "")
            else:
                text = reply
            hit = bool(re.search(val, text, re.I))
            if (key == "noreply") == hit:  # noreply fails when it matches; the others fail when they do not
                missed.append(term)
        elif key == "noprocess":
            if val not in NAMING_PROGRAMS:
                missed.append(term)
            elif not any(ln == "running: none" for ln in naming_processes(val)):
                missed.append(term)
        else:
            missed.append(f"unknown term {term}")
    return missed


def naming(base, out_dir, only=None):
    """cu31: run the naming-check rows (nf01-nf34 + three Paint rows) live against open-app. Each row force-closes its app BEFORE
    the request, types the row's exact text as desktop_app, force-closes the app AFTER it, and prints PASS or FAIL with the raw
    reply. Writes <out-dir>/naming-<id>.json (the raw reply) and <out-dir>/naming.json (all rows); exit 0 when every row passed,
    1 when one failed (including a force-close that could not end the app), 2 when a row name is unknown."""
    node_id = os.environ.get("REGRESS_MACHINE") or "overlord"
    ids = [str(r["id"]) for r in NAMING_ROWS]
    if only:
        unknown = [str(x) for x in only if x not in ids]
        if unknown:
            print(f"STOP: no naming row {', '.join(unknown)}. The rows are: {' '.join(ids)}")
            return 2
    rows = [r for r in NAMING_ROWS if not only or r["id"] in only]
    os.makedirs(out_dir, exist_ok=True)
    results, n_pass = [], 0
    for r in rows:
        ok_b, before = naming_forceclose(r["app"])
        rec = {"id": r["id"], "form": r["form"], "typed": r["typed"], "app": r["app"], "expect": r["expect"],
               "forceclose_before": before}
        print(f"{r['id']} force-close before: {' | '.join(before)}")
        if not ok_b:
            rec.update({"pass": False, "why": "force-close before the request failed; nothing was sent"})
            print(f"FAIL {r['id']} [{r['form']}] force-close before failed: {' | '.join(before)}")
            results.append(rec)
            continue
        st, resp = call(base, "POST", OPEN_APP, {"node_id": node_id, "desktop_app": r["typed"]}, timeout=120)
        raw = {"at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "request": {"node_id": node_id, "desktop_app": r["typed"]},
               "http_status": st, "answer": resp}
        ok_a, after = naming_forceclose(r["app"])
        print(f"{r['id']} force-close after: {' | '.join(after)}")
        alts = [alt.strip() for alt in str(r["expect"]).split(" || ")]
        fails = [naming_check([t for t in alt.split(";") if t], st, resp) for alt in alts]
        missed = min(fails, key=len)
        passed = not missed
        if not ok_a:
            passed = False
            missed.append(f"force-close after the request failed: {' | '.join(after)}")
        with open(os.path.join(out_dir, f"naming-{r['id']}.json"), "w", encoding="utf-8") as f:
            json.dump(raw, f, indent=1, ensure_ascii=False)
        verdict = "PASS" if passed else "FAIL"
        n_pass += int(passed)
        print(f"{verdict} {r['id']} [{r['form']}] typed={json.dumps(r['typed'], ensure_ascii=False)} http={st} "
              f"{'missed: ' + ', '.join(missed) + ' ' if missed else ''}raw={json.dumps(raw, ensure_ascii=False)}")
        rec.update({"http_status": st, "answer": resp, "forceclose_after": after, "pass": passed, "missed": missed})
        results.append(rec)
    summary = {"at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "node_id": node_id, "rows": results,
               "passed": n_pass, "total": len(results)}
    with open(os.path.join(out_dir, "naming.json"), "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=1, ensure_ascii=False)
    print(f"naming checks: {n_pass} of {len(results)} PASS")
    return 0 if n_pass == len(results) else 1


if __name__ == "__main__":
    a = sys.argv[1:]
    if len(a) == 3 and a[0] == "preflight":
        sys.exit(preflight(a[1], a[2]))
    if len(a) == 2 and a[0] == "leftcheck":
        sys.exit(leftcheck(a[1]))
    if len(a) in (4, 5) and a[0] == "run":
        sys.exit(run(a[1], a[2], a[3], a[4] if len(a) == 5 else None))
    if len(a) in (3, 5) and a[0] == "naming" and (len(a) == 3 or a[3] == "--only"):
        sys.exit(naming(a[1], a[2], [x for x in str(a[4] if len(a) == 5 else "").split(",") if x] if len(a) == 5 else None))
    print(__doc__)
    sys.exit(2)
