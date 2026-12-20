#!/usr/bin/env python3
"""v1.4.0 cu12e desktop regression driver. It does what the owner does (design docs/v1.4.0/cu0-computer-use-design.md sections 7, 8;
structure from scripts/regress-page-chat/driver.py): Ryzen has no minion, so a mission can only answer "cannot run desktop apps"
(verified live 21 Dec 2026, all 12 requests ended never_planned). The Overlord chat does run the app. One request is:

  1. wait until the Overlord chat is idle (never talk over a turn);
  2. close the leftover windows of the app that THIS harness opened (or that are known scratch of an earlier card); a window it did
     not open is never closed: the request is refused and the reason names the window;
  3. open the app as the owner does: POST /mission/api/missions/_none/open-app {node_id, desktop_app} (the agent cannot launch);
  4. make it blank (Notepad emptied, Calculator cleared) and check that it is (remote.sh uia blank / read);
  5. POST /mission/api/assist {screen: operate, text} in the page's own session (never New chat), the leading "Open X" rewritten to
     "X is already open.", every other word identical; poll the chat and its live step lines every POLL_S;
  6. read the app's final text back (remote.sh uia read) and close the window it opened.

Asks in the chat are answered by the harness, never by the model: the per-app "Let Kheira use <app>?" is approved (this request
only); a real-mouse/keyboard (foreground) ask and every sensitive-act ask (Save, ...) are DENIED, so nothing is saved and the
owner's mouse is not moved. The chat's own stop is pressed only after SILENT_S (9 minutes) with no new step and no new message; the
fleet-wide stop is never used. It never changes a model or a setting.

  driver.py preflight <base> <out-dir>           exit 0 when nothing else runs, 2 (STOP line) when a mission runs
  driver.py run <base> <out-dir> <label> [tsv]   one request of requests.tsv (or of the tsv given: run.sh --set apps passes
                                                 requests_apps.tsv); writes <out-dir>/<label>.json (+ .raw.json, .jsonl)
Env: REGRESS_MACHINE (the node id open-app names, default overlord), REGRESS_SCRATCH (the Windows scratch folder on the machine),
     REGRESS_IDLE_WAIT (seconds to wait for an idle chat, default 1200), REGRESS_SSH_HOST (for remote.sh)."""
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
OPEN_WAIT_S = 30
# `desktop:<name>` is the program's file name without .exe, lower case (docs/app-ops.md "Desktop apps"): it is the `app` of the pane
# list row, so a window is told by it. googleearth.exe and EXCEL.EXE are the two files docs/v1.4.0/cu12b/install-check.txt found on
# Ryzen. The display name is the owner's word for the app and what open-app is given.
APP_IDS = {"notepad": ("desktop:notepad", "Notepad"), "calculator": ("desktop:calculator", "Calculator"), "paint": ("desktop:paint", "Paint"),
           "earth": ("desktop:googleearth", "Google Earth Pro"), "excel": ("desktop:excel", "Excel")}
# Files an earlier card left open as Notepad tabs ("*cu2-np.txt - Notepad"): known scratch, safe to close. Nothing else is.
KNOWN_SCRATCH = ("cu2-np.txt",)
INPUT_RE = re.compile(r"real mouse|keyboard|foreground|to the front", re.I)
CONSENT_RE = re.compile(r"^\s*let kheira use\b", re.I)
ASSIST_GET = "/mission/api/assist?screen=operate"
OPEN_APP = "/mission/api/missions/_none/open-app"
CLOSE_APP = "/mission/api/missions/_none/close-app"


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
    raise SystemExit(f"STOP: no request {label} in {os.path.basename(tsv)}")


def _remote(*args, timeout=90):
    p = subprocess.run(["bash", os.path.join(HERE, "remote.sh"), *args], capture_output=True, text=True, timeout=timeout)
    return p.returncode, [ln for ln in p.stdout.splitlines() if ln.strip()]


def remote_exists(path):
    out = _remote("exists", path)[1]
    return True if out and out[-1] == "yes" else False if out and out[-1] == "no" else None


def remote_uia(mode, pid, title=""):
    """The app's own window read or blanked over ssh (remote.sh uia, in the owner's session): (ok, lines). `read` lines are the
    UI Automation text of the window: text "<value>" for an Edit/Document, Calculator's `Display is N`, pane "<name>" controls,
    then a picture sha256 line. `blank` empties Notepad / clears Calculator."""
    rc, out = _remote("uia", mode, str(pid), title, timeout=180)
    ok = rc == 0 and bool(out) and out[0] == "ok"
    return ok, (out[1:] if ok else out)


def holds_text(app, lines):
    """What a window still holds that a request would trip over (Notepad: any text; Calculator: a display other than 0)."""
    if app == "notepad":
        return [m.group(1) for ln in lines for m in [re.match(r'^text "(.+)"$', ln, re.S)] if m]
    if app == "calculator":
        return [m.group(1) for ln in lines for m in [re.match(r"^Display is (?!0$)(.+)$", ln)] if m]
    return []


def app_panes(panes, app_id):
    return [p for p in panes or [] if str(p.get("pane_id", "")).startswith("desktop:") and p.get("app") == app_id]


def is_known_scratch(title):
    return str(title or "").lstrip("*").split(" - ")[0] in KNOWN_SCRATCH


def run(base, out_dir, label, tsv=None):
    row = read_row(label, tsv)
    scratch = os.environ.get("REGRESS_SCRATCH", "")
    node_id = os.environ.get("REGRESS_MACHINE") or "overlord"
    idle_wait = float(os.environ["REGRESS_IDLE_WAIT"]) if "REGRESS_IDLE_WAIT" in os.environ else float(IDLE_WAIT_S)
    with open(os.path.join(out_dir, "plan.json"), encoding="utf-8") as f:
        plan = json.load(f)
    image = scratch + "\\" + plan.get("images", {}).get(label, "") if row["kind"] != "task" else ""
    app_id, app_name = APP_IDS[row["app"]]
    text = already_open(row["text"].replace("{scratch}", scratch).replace("{image}", image), app_name)
    log = open(os.path.join(out_dir, f"{label}.jsonl"), "a", buffering=1, encoding="utf-8")
    opened_path = os.path.join(out_dir, "opened.json")  # the panes this harness opened and has not closed: the only ones it may close

    def rec(kind, **kw):
        log.write(json.dumps({"t": time.time(), "kind": kind, **kw}, ensure_ascii=False) + "\n")

    def opened():
        try:
            with open(opened_path, encoding="utf-8") as f:
                return list(json.load(f))
        except (OSError, ValueError):
            return []

    def set_opened(ids):
        with open(opened_path, "w", encoding="utf-8") as f:
            json.dump(sorted(set(ids)), f)

    def panes():
        st, d = call(base, "GET", f"/mission/api/minion-panes?node={urllib.parse.quote(node_id)}")
        return (d.get("panes") or []) if st == 200 and isinstance(d, dict) else None

    def close(pane_id):
        st, d = call(base, "POST", CLOSE_APP, {"node_id": node_id, "pane_id": pane_id})
        rec("close", pane_id=pane_id, status=st, resp=d)
        set_opened([p for p in opened() if p != pane_id])
        return st

    def finish(status, reason="", pane_id=None, resp=None, msgs=None, asks=(), secs=0.0, stopped=False, look=(), extra=None):
        t = transcript_chat(label, pane_id, resp, msgs, asks, secs, stopped, look, status=status, reason=reason)
        t.update(extra or {})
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

    # 2. leftover windows of this app: only ones this harness opened or known scratch are closed; any other is refused by name
    before = panes()
    if before is None:
        return finish("refused", "the pane list did not answer, so leftover windows cannot be told apart; nothing was opened")
    closed = []
    for p in app_panes(before, app_id):
        pid_, title = p.get("pane_id"), p.get("title")
        if pid_ in opened() or is_known_scratch(title):
            rec("leftover_close", pane_id=pid_, title=title)
            close(pid_)
            closed.append(p)
        else:
            reason = (f'a {app_name} window that this harness did not open is already there: "{title}" ({pid_}). It is not closed; '
                      f"close it yourself and run again")
            rec("leftover_refused", pane_id=pid_, title=title)
            return finish("refused", reason)
    if closed:
        gone = {p.get("pane_id") for p in app_panes(panes() or [], app_id)}
        for p in closed:
            if p.get("pane_id") in gone:
                return finish("refused", f'the leftover {app_name} window "{p.get("title")}" ({p.get("pane_id")}) is still open after close-app '
                                         f"(closing it probably asks to save); nothing was opened")

    # 3. open the app as the owner does
    t_open = time.time()
    st, d = call(base, "POST", OPEN_APP, {"node_id": node_id, "desktop_app": app_name}, timeout=120)
    rec("open", status=st, resp=d)
    pane_id = d.get("pane_id") if isinstance(d, dict) else None
    if st != 200:
        return finish("never_opened", f"{app_name} did not open: open-app answered {st}: {_message(d)}")
    if not pane_id:
        return finish("never_opened", f"{app_name} did not open: open-app answered {st} but gave no window (no pane_id)")
    set_opened(opened() + [pane_id])
    shown = False
    while True:
        if any(p.get("pane_id") == pane_id for p in panes() or []):
            shown = True
            break
        if time.time() - t_open >= OPEN_WAIT_S:
            break
        time.sleep(POLL_S)
    if not shown:
        return finish("never_opened", f"{app_name} opened as {pane_id} but the window never showed in the pane list within {OPEN_WAIT_S:g} s",
                      pane_id=pane_id)
    pid, title = d.get("pid"), d.get("title") or ""

    def leave(status, reason):
        close(pane_id)
        return finish(status, reason, pane_id=pane_id)

    # 4. blank: a leftover unsaved Notepad made the agent refuse to type, so every request starts from an empty window
    if row["app"] in ("notepad", "calculator"):
        ok, lines = remote_uia("blank", pid, title)
        rec("blank", ok=ok, lines=lines)
        if not ok:
            return leave("not_blank", f"{app_name} could not be made blank ({' | '.join(lines)[:200] or 'no answer'}); nothing was asked")
        ok, lines = remote_uia("read", pid, title)
        rec("read_blank", ok=ok, lines=lines)
        if not ok:
            return leave("not_blank", f"{app_name} could not be read to check that it is blank ({' | '.join(lines)[:200] or 'no answer'}); nothing was asked")
        left = holds_text(row["app"], lines)
        if left:
            return leave("not_blank", f'{app_name} is not blank after the blank step, it still holds "{left[0][:80]}"; nothing was asked')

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
    last_n, last_change, mine, stopped = -1, time.time(), False, False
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

    # 6. the app's final text, read back from the window itself; then the window this harness opened is closed
    ok, look = remote_uia("read", pid, title)
    rec("read", ok=ok, lines=look)
    if not ok:
        look = []
    close(pane_id)
    left_open = any(p.get("pane_id") == pane_id for p in panes() or [])
    files = {}
    for term in row["expect"]:
        if term.startswith("file-absent:"):
            name = term.split(":", 1)[1]
            files[name] = remote_exists(scratch + "\\" + name)
    status = "stopped" if stopped else ("failed" if st != 200 else None)
    rec("end", secs=secs, steps=len(seen_steps), post_status=st, left_open=left_open)
    return finish(status, f"the chat answered {st}: {_message(resp)}" if st != 200 and not stopped else "", pane_id=pane_id,
                  resp=resp if st == 200 else {}, msgs=new_msgs, asks=asks, secs=secs, stopped=stopped, look=look,
                  extra={"files": files, "read_back_ok": ok, **({"left_open": pane_id} if left_open else {})})


if __name__ == "__main__":
    a = sys.argv[1:]
    if len(a) == 3 and a[0] == "preflight":
        sys.exit(preflight(a[1], a[2]))
    if len(a) in (4, 5) and a[0] == "run":
        sys.exit(run(a[1], a[2], a[3], a[4] if len(a) == 5 else None))
    print(__doc__)
    sys.exit(2)
