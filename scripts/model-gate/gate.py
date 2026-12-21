#!/usr/bin/env python3
"""v1.4.0 cu17a model gate (run.sh starts it): select one model through Welcome, then prove that model answers everything.
gate.py <base-url> <provider or ""> <model or "">   (empty: the model Welcome shows now)"""
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

BASE, PROVIDER, MODEL = sys.argv[1:4]
# The one agent with a model of its own (aux-node agent_profiles.ts OWN_MODEL_PROFILES).
OWN_MODEL = {"background"}
CHAT = "Model gate check. Reply with one short line: the gate is on."
PICTURE = ("Model gate check. Look at the picture at https://www.google.com/images/branding/googlelogo/2x/googlelogo_color_272x92dp.png "
           "and tell me in one line what it shows. Say plainly if you could not look at it.")


def http(method, path, body=None, timeout=60):
    req = urllib.request.Request(BASE.rstrip("/") + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.loads(r.read().decode() or "{}")
    except urllib.error.HTTPError as e:
        return e.code, {"raw": e.read().decode(errors="replace")[:400]}
    except (OSError, ValueError) as e:
        return 0, {"raw": str(e)[:300]}


def probe(*args):
    out = subprocess.run(["bash", os.environ["MODEL_GATE_PROBE"], *map(str, args)], capture_output=True, text=True, timeout=120).stdout
    lines = [l for l in out.splitlines() if l.startswith("{")]
    if not lines:
        raise RuntimeError(f"the read-only probe gave no answer ({' '.join(map(str, args))}): {out.strip()[:300]}")
    return json.loads(lines[-1])


def stop(why):
    print(f"STOP: {why} Nothing was changed.")
    sys.exit(2)


def select(name, provider, model):
    st, d = http("PUT", "/mission/api/welcome", {"name": name, "provider": provider, "model": model})
    return None if st == 200 else f"PUT /mission/api/welcome answered {st}: {d.get('raw', '')}"


def ask(label, text):
    t0 = time.time()
    st, d = http("POST", "/mission/api/assist", {"screen": "operate", "text": text}, timeout=900)
    say = d.get("say") or d.get("text") or d.get("raw") or json.dumps(d)[:300]
    print(f"{label}: HTTP {st}, {time.time() - t0:.0f} s, answer: {' '.join(str(say).split())[:400]}")
    return st


def judge_files(selected):
    f, bad = probe("files"), []
    for agent, model in f["agents"].items():
        ok = agent in OWN_MODEL or model == selected
        print(f"  agents/{agent}.toml: {model or '(no model)'}{' (keeps its own model)' if agent in OWN_MODEL else '' if ok else '   <-- not the selected model'}")
        if not ok:
            bad.append(f"agents/{agent}.toml holds {model or 'no model'}, not {selected}")
    if selected not in f["sections"]:
        bad.append(f"models.toml has no section for {selected}")
    return bad


def judge_rows(selected, rows):
    bad, lanes = [], set()
    for r in rows:
        agent, kind = r.get("agent"), r["kind"]
        if agent in OWN_MODEL:
            continue
        what = "unreadable" if r.get("unreadable") else f"{r.get('from')} -> {r.get('to')}" if kind != "usage" else f"{r.get('model')} ({r.get('provider')}, lane {r.get('lane')})"
        print(f"  ledger {r['seq']} {r['ts']} {kind} {agent}: {what}")
        if r.get("unreadable"):
            bad.append(f"ledger row {r['seq']} ({kind}) could not be read")
        elif kind != "usage":
            bad.append(f"{agent} moved to another model: {what}")
        elif r.get("model") != selected:
            bad.append(f"{agent} was answered by {r.get('model')}, not {selected}")
        else:
            lanes.add(r.get("lane"))
    if "main" not in lanes:
        bad.append(f"no ledger row shows {selected} answering the chat")
    if "vision" not in lanes:
        bad.append(f"no ledger row shows {selected} looking at the picture")
    return bad


def main():
    st, v = http("GET", "/mission/api/version")
    if st != 200:
        stop(f"{BASE} does not answer ({v.get('raw')}).")
    st, found = http("GET", "/mission/api/welcome")
    if st != 200 or not found.get("done") or not found.get("model"):
        stop("Welcome holds no saved model on this node.")
    running = [m.get("name") or m.get("mission_id") for m in http("GET", "/mission/api/missions")[1].get("missions", []) if m.get("state") == "running"]
    if running:
        stop(f"a mission is running: {', '.join(map(str, running))}.")
    st, d = http("GET", "/mission/api/machines")
    others = [m.get("host") for m in d.get("machines", []) if m.get("role") != "overlord" and m.get("online")] if st == 200 else ["(the list did not answer)"]
    if others:
        stop(f"other machines are online: {', '.join(map(str, others))}.")
    if http("GET", "/mission/api/assist?screen=operate")[1].get("working"):
        stop("the chat is answering someone right now.")
    provider, model = (PROVIDER, MODEL) if MODEL else (found["provider"], found["model"])
    seq = probe("seq")["seq"]
    print(f"node version {v.get('version')}, found model {found['model']} ({found['provider']}), selected for this run {model} ({provider})")
    print("agent files before:")
    judge_files(found["model"])
    bad = []
    try:
        why = select(found["name"], provider, model)
        if why:
            bad.append(why)
        else:
            print(f"agent files after the Welcome save of {model}:")
            bad += judge_files(model)
            for label, text in (("chat", CHAT), ("picture", PICTURE)):
                if ask(label, text) != 200:
                    bad.append(f"the {label} question got no answer")
            time.sleep(float(os.environ.get("MODEL_GATE_SETTLE", "5")))
            print("which model answered:")
            bad += judge_rows(model, probe("rows", seq)["rows"])
    except Exception as e:  # the found model is put back whatever went wrong
        bad.append(f"the run broke: {e}")
    finally:
        if (provider, model) != (found["provider"], found["model"]):
            why = select(found["name"], found["provider"], found["model"])
            shown = http("GET", "/mission/api/welcome")[1].get("model")
            print(f"found model put back: Welcome shows {shown}")
            if why or shown != found["model"]:
                bad.append(f"THE FOUND MODEL WAS NOT PUT BACK, choose {found['model']} on the Welcome page: {why or shown}")
    for b in bad:
        print(f"  FAIL  {b}")
    print(f"FAIL: {len(bad)} problem(s); the selected model was {model}" if bad else f"PASS: {model} is in every agent file and answered the chat and the picture")
    return 1 if bad else 0


sys.exit(main())
