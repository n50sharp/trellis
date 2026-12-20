#!/usr/bin/env python3
"""v1.4.0 cu12a desktop regression driver (design docs/v1.4.0/cu0-computer-use-design.md sections 7, 8; structure from
scripts/regress-page-chat/driver.py).

One request = one mission on the node, pinned to the test machine (Ryzen), with the request's desktop app:
  POST /mission/api/missions (with planner fields) -> wait until state leaves draft/planning -> approve any pending plan
  approval for this mission once via POST /mission/api/assist/approval -> POST /mission/api/<id>/start if still planned and no
  plan approval was pending -> poll the mission and its chat every 2 s.
If a mission never leaves draft/planning within PLAN_TIMEOUT_S (or gets plan_error), it is written as status "never_planned"
(FAIL naming its state, not a harness stop). Asks in the mission chat are answered by the harness, never by the model: the
per-app "Let Kheira use <app>?" is approved for this mission; a real-mouse/keyboard (foreground) ask and every sensitive-act
ask (Save, ...) are DENIED, so nothing is saved and the owner's mouse is not moved. After TIMEOUT_S with the mission still
running the harness presses that mission's own Stop (POST /mission/api/<id>/stop), never anything fleet-wide. It never changes
a model or a setting.

  driver.py preflight <base> <out-dir>           exit 0 when nothing else runs, 2 (STOP line) when a mission runs
  driver.py run <base> <out-dir> <label> [tsv]   one request of requests.tsv (or of the tsv given: run.sh --set apps passes
                                                 requests_apps.tsv); writes <out-dir>/<label>.json (+ .raw.json)
Env: REGRESS_MACHINE (the machine name the planner matches, e.g. NGOM-RYZEN5800X), REGRESS_SCRATCH (the Windows scratch
     folder on the machine), REGRESS_PLAN_TIMEOUT (seconds to wait for planned, default 120), REGRESS_TIMEOUT (seconds to run
     after planning, default 420), REGRESS_SSH_HOST (for remote.sh, file checks)."""
import json
import os
import re
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
CTX = ssl.create_default_context()
POLL_S = 2
PLAN_TIMEOUT_S = 120
PLANNING_STATES = {"", "draft", "planning"}
ENDED = {"done", "failed", "stopped", "blocked", "ended", "cancelled", "needs_info", "complete", "completed"}
# `desktop:<name>` is the program's file name without .exe, lower case (docs/app-ops.md "Desktop apps"): googleearth.exe and EXCEL.EXE
# are the two files docs/v1.4.0/cu12b/install-check.txt found on Ryzen. The display name is the owner's word for the app.
APP_IDS = {"notepad": ("desktop:notepad", "Notepad"), "calculator": ("desktop:calculator", "Calculator"), "paint": ("desktop:paint", "Paint"),
           "earth": ("desktop:googleearth", "Google Earth Pro"), "excel": ("desktop:excel", "Excel")}
INPUT_RE = re.compile(r"real mouse|keyboard|foreground|to the front", re.I)
CONSENT_RE = re.compile(r"^\s*let kheira use\b", re.I)


def classify_ask(text):
    """consent = the per-app approval (approved for this mission); input = foreground/real input (denied); act = a
    sensitive act such as Save (denied, and counted as an ask shown)."""
    if INPUT_RE.search(text or ""):
        return "input"
    if CONSENT_RE.search(text or ""):
        return "consent"
    return "act"


def stop_path(mission_id):
    return f"/mission/api/{urllib.parse.quote(mission_id, safe='')}/stop"


def build_create_body(label, text, app_id, app_name, machine=""):
    """Build POST /mission/api/missions body with the planner fields (from mission_cards_ryzen.py) and desktop app_id."""
    fields = {
        "objective": text,
        "apps": [{"app_id": app_id, "source": "desktop", "name": app_name}],
        "systems": [app_name],
        "plan_style": "cards",
        "sub_objectives": [f"Run it on {machine}, in the {app_name} app."] if machine else [f"Run it in the {app_name} app."],
    }
    if machine:
        fields["machines"] = [machine]
        fields["roles"] = [{"name": machine, "does": f"runs the {app_name} app"}]
    return {"name": f"regress-desktop {label}", "text": text, "plan_style": "cards", "fields": fields}


def is_plan_approval_for(msg, mission_id):
    """True only for a pending plan approval belonging to mission_id (never other missions, expired cards, or action asks)."""
    ap = msg.get("approval") if isinstance(msg, dict) else None
    if not isinstance(ap, dict) or ap.get("state") != "pending":
        return False
    rid = str(ap.get("request_id") or "")
    if not rid:
        return False
    if ap.get("kind") != "plan" and not rid.startswith("plan:"):
        return False
    ap_mid = ap.get("mission_id")
    if ap_mid is not None and str(ap_mid) != str(mission_id):
        return False
    if rid.startswith("plan:") and not rid.startswith(f"plan:{mission_id}:"):
        return False
    return True


def pending_plan_approvals(assist, mission_id):
    msgs = assist if isinstance(assist, list) else ((assist or {}).get("messages") or [])
    return [m["approval"] for m in msgs if is_plan_approval_for(m, mission_id)]


def _walk(x):
    if isinstance(x, dict):
        yield x
        for v in x.values():
            yield from _walk(v)
    elif isinstance(x, list):
        for v in x:
            yield from _walk(v)


def card_reports(*docs):
    """Every CardReport (aux/packages/mission/src/card/types.ts: card_id, status, gates, ...) found in the answers."""
    return [d for doc in docs for d in _walk(doc) if isinstance(d, dict) and "card_id" in d and "gates" in d and "status" in d]


def transcript_from(label, mission_id, mission, chat, asks, secs, stopped, kanban=None):
    reports = card_reports(mission, kanban)
    rep = reports[-1] if reports else None
    look, gates = [], []
    if rep:
        gates = [{k: g.get(k) for k in ("id", "met", "by", "claimed", "evidence")} for g in rep.get("gates") or []]
        for g in gates:
            if g.get("by") == "runner":
                for ln in str(g.get("evidence") or "").splitlines():
                    ln = ln.strip()
                    if ln and ln not in look:
                        look.append(ln)
    said = []
    if rep and rep.get("summary"):
        said.append(str(rep["summary"]))
    for m in chat or []:
        if isinstance(m, dict) and not str(m.get("from", "")).startswith("human:") and m.get("type") != "approval":
            txt = str(m.get("text") or "")
            if txt and txt not in said:
                said.append(txt)
    calls = ((rep or {}).get("stats") or {}).get("model_requests")
    model = next((d["model"] for d in _walk(rep) if isinstance(d.get("model"), str)), None) if rep else None
    status = "stopped" if stopped else (rep or {}).get("status") or str(((mission or {}).get("mission") or {}).get("state") or "no_report")
    return {"label": label, "mission_id": mission_id, "model": model, "status": status, "stopped_by_harness": bool(stopped),
            "secs": secs, "model_calls": calls if isinstance(calls, int) else None, "asks": list(asks), "reply": "\n".join(said),
            "gates": gates, "fresh_look": look, "files": {}}


# ---- live part (needs the node; never run by selftest.py) ----

def call(base, method, path, body=None, timeout=60):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(base + path, data=data, method=method, headers={"Content-Type": "application/json", "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=CTX) as r:
            t = r.read().decode()
            return r.status, (json.loads(t) if t.strip() else {})
    except urllib.error.HTTPError as e:
        return e.code, {"raw": e.read().decode(errors="replace")[:500]}
    except Exception as e:  # network trouble is logged; the poll goes on
        return 0, {"error": str(e)[:300]}


def _state(m):
    return str(((m or {}).get("mission") or m or {}).get("state") or "").lower()


def _plan_error(m):
    return str(((m or {}).get("mission") or m or {}).get("plan_error") or "").strip()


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


def remote_exists(path):
    p = subprocess.run(["bash", os.path.join(HERE, "remote.sh"), "exists", path], capture_output=True, text=True, timeout=90)
    out = p.stdout.strip().splitlines()
    return True if out and out[-1] == "yes" else False if out and out[-1] == "no" else None


def run(base, out_dir, label, tsv=None):
    row = read_row(label, tsv)
    scratch = os.environ.get("REGRESS_SCRATCH", "")
    machine = os.environ.get("REGRESS_MACHINE", "")
    timeout_s = int(os.environ.get("REGRESS_TIMEOUT", "420"))
    plan_timeout_s = float(os.environ["REGRESS_PLAN_TIMEOUT"]) if "REGRESS_PLAN_TIMEOUT" in os.environ else float(PLAN_TIMEOUT_S)
    with open(os.path.join(out_dir, "plan.json"), encoding="utf-8") as f:
        plan = json.load(f)
    image = scratch + "\\" + plan.get("images", {}).get(label, "") if row["kind"] != "task" else ""
    text = row["text"].replace("{scratch}", scratch).replace("{image}", image)
    app_id, app_name = APP_IDS[row["app"]]
    log = open(os.path.join(out_dir, f"{label}.jsonl"), "a", buffering=1, encoding="utf-8")

    def rec(kind, **kw):
        log.write(json.dumps({"t": time.time(), "kind": kind, **kw}, ensure_ascii=False) + "\n")

    body = build_create_body(label, text, app_id, app_name, machine)
    st, created = call(base, "POST", "/mission/api/missions", body)
    rec("create", status=st, resp=created)
    mid = next((d.get("id") or d.get("mission_id") for d in _walk(created) if isinstance(d, dict) and (d.get("id") or d.get("mission_id"))), None)
    if st not in (200, 201) or not mid:
        print(f"STOP: creating the mission for {label} answered {st}: {json.dumps(created)[:200]}")
        return 2
    enc = urllib.parse.quote(str(mid), safe="")
    t_plan = time.time()
    mission = created
    last_state = _state(created)
    while last_state in PLANNING_STATES:
        err = _plan_error(mission)
        elapsed = time.time() - t_plan
        if err or elapsed >= plan_timeout_s:
            secs = round(elapsed, 1)
            wait_label = f"{int(round(secs))} s" if err else f"{plan_timeout_s:g} s"
            reason = f"stuck in {last_state or 'unknown'} after {wait_label}"
            if err:
                reason = f"{reason}: {err}"
            rec("plan_timeout", state=last_state, secs=secs, plan_error=err, reason=reason)
            t = {"label": label, "mission_id": str(mid), "model": None, "status": "never_planned",
                 "stopped_by_harness": False, "mission_state": last_state or "unknown", "reason": reason,
                 "secs": secs, "model_calls": None, "asks": [], "reply": "", "gates": [], "fresh_look": [], "files": {}}
            with open(os.path.join(out_dir, f"{label}.raw.json"), "w", encoding="utf-8") as f:
                json.dump({"created": created, "mission": mission, "chat": [], "kanban": {}}, f, indent=1)
            with open(os.path.join(out_dir, f"{label}.json"), "w", encoding="utf-8") as f:
                json.dump(t, f, indent=1)
            print(json.dumps({"label": label, "mission": mid, "secs": secs, "status": t["status"], "reason": reason, "asks": 0, "stopped": False}))
            return 0
        time.sleep(POLL_S)
        _, mission = call(base, "GET", f"/mission/api/missions/{enc}")
        last_state = _state(mission)

    approved_plans = set()

    def approve_pending_plans():
        _, assist = call(base, "GET", f"/mission/api/assist?screen=operate&mission_id={enc}")
        approved_any = False
        for ap in pending_plan_approvals(assist, mid):
            rid = str(ap["request_id"])
            if rid in approved_plans:
                continue
            approved_plans.add(rid)
            st_ap, resp_ap = call(base, "POST", "/mission/api/assist/approval",
                                  {"request_id": rid, "decision": "approve", "mission_id": str(mid)})
            rec("plan_approve", request_id=rid, status=st_ap, resp=resp_ap)
            approved_any = True
        return approved_any

    if last_state == "planned" and not approve_pending_plans():
        st, started = call(base, "POST", f"/mission/api/{enc}/start", {})
        rec("start", status=st, resp=started)

    t0, asks, handled, stopped, t_stop = time.time(), [], set(), False, 0.0
    chat, kanban = [], {}
    while True:
        time.sleep(POLL_S)
        _, mission = call(base, "GET", f"/mission/api/missions/{enc}")
        last_state = _state(mission)
        if last_state == "planned":
            approve_pending_plans()
        _, ch = call(base, "GET", f"/mission/api/{enc}/chat")
        chat = ch if isinstance(ch, list) else (ch.get("messages") or [])
        for m in chat:
            if m.get("type") != "approval" or m.get("msg_id") in handled:
                continue
            open_actions = {a.get("action") for a in m.get("actions") or [] if not a.get("done")}
            if not open_actions & {"approve", "deny"}:
                continue
            handled.add(m.get("msg_id"))
            kind = classify_ask(m.get("text", ""))
            answer = "approve" if kind == "consent" else "deny"
            st, resp = call(base, "POST", f"/mission/api/{enc}/chat/{urllib.parse.quote(str(m.get('msg_id')), safe='')}/{answer}", {})
            asks.append({"kind": kind, "text": m.get("text", ""), "answer": answer, "post_status": st})
            rec("ask", kind=kind, text=m.get("text", ""), answer=answer, status=st)
        reports = card_reports(mission)
        if last_state in ENDED or (reports and reports[-1].get("status") in ENDED):
            break
        if not stopped and time.time() - t0 > timeout_s:
            stopped = True
            st, resp = call(base, "POST", stop_path(str(mid)), {})
            rec("stop", status=st, resp=resp)
            t_stop = time.time()
        if stopped and time.time() - t_stop > 60:
            break
    secs = round(time.time() - t0, 1)
    _, kanban = call(base, "GET", f"/mission/api/{enc}/kanban")
    t = transcript_from(label, str(mid), mission, chat, asks, secs, stopped, kanban)
    for term in row["expect"]:
        if term.startswith("file-absent:"):
            name = term.split(":", 1)[1]
            t["files"][name] = remote_exists(scratch + "\\" + name)
    with open(os.path.join(out_dir, f"{label}.raw.json"), "w", encoding="utf-8") as f:
        json.dump({"created": created, "mission": mission, "chat": chat, "kanban": kanban}, f, indent=1)
    with open(os.path.join(out_dir, f"{label}.json"), "w", encoding="utf-8") as f:
        json.dump(t, f, indent=1)
    print(json.dumps({"label": label, "mission": mid, "secs": secs, "status": t["status"], "asks": len(asks), "stopped": stopped}))
    return 0


if __name__ == "__main__":
    a = sys.argv[1:]
    if len(a) == 3 and a[0] == "preflight":
        sys.exit(preflight(a[1], a[2]))
    if len(a) in (4, 5) and a[0] == "run":
        sys.exit(run(a[1], a[2], a[3], a[4] if len(a) == 5 else None))
    print(__doc__)
    sys.exit(2)
