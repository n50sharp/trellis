#!/usr/bin/env python3
"""K48 page-chat regression: read the run folder (driver logs + the read-only ledger/stored-session reads) and print ONE table
and PASS / FAIL. Exit 0 = PASS (warnings allowed), 1 = FAIL. Criteria and their sources: README.md in this folder.

Inputs in <run-dir>: plan.json (labels, texts, kinds, turn ids), <label>.jsonl (driver.py), ledger.jsonl (ledger.mjs turns),
guards.json (trellis audit --kind guard_notice), session.json (trellis session show). Usage: analyse.py <run-dir>
Built from the K33-K47 scratch analysers: turns.py, steps.py, stall38.py, after_guard.py, stored47.py, labels.py."""
import datetime
import json
import os
import re
import sys

RUN = sys.argv[1]
plan = json.load(open(os.path.join(RUN, "plan.json"), encoding="utf-8"))
TURNS = plan["turns"]  # [{label, text, kind: route|search, place(s), turn_id}]
START = plan["started_at"]  # ISO UTC of the first send

# --- closing lines the runtime/aux write when a turn did not finish (aux-node wire_ui_minion.ts K31, agent-runtime turn_stop.ts K16)
CLOSE = re.compile(
    r"The model stopped answering|so the answer was not finished|I could not [^.\n]{0,80} times|Tell me what to do next"
    r"|stopped answering and was ended|^\s*(\S+:\s*)?\(no answer\)\s*$|The agent stopped: ",
    re.M,
)
# --- junk the deepseek runaways wrote (K36 separators, K43 criatura / tick, literal tool_result)
JUNK = re.compile(r"criatura|cryptocurrency|\bnope\b|tick(tick)+|tool_result|\bturns(?=[A-Z])")
ROUTE_FOUND = re.compile(r"\d+\s*(min|h)\b[^\n]{0,40}?\d+(\.\d+)?\s*km", re.I)


def load_json(name, default=None):
    p = os.path.join(RUN, name)
    if not os.path.exists(p):
        return default
    raw = open(p, encoding="utf-8", errors="replace").read()
    i = min([x for x in (raw.find("{"), raw.find("[")) if x >= 0], default=-1)
    return json.loads(raw[i:]) if i >= 0 else default


def tsec(s):
    """seconds since epoch from any ISO-ish UTC stamp (ledger stamps have 7 fraction digits)."""
    m = re.match(r"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(\.\d+)?", s)
    base = datetime.datetime.fromisoformat(m.group(1)).replace(tzinfo=datetime.timezone.utc).timestamp()
    return base + (float(m.group(2)) if m.group(2) else 0.0)


# ------------------------------------------------------------------ driver logs (per turn)
drv = {}
for t in TURNS:
    rows = [json.loads(l) for l in open(os.path.join(RUN, t["label"] + ".jsonl"), encoding="utf-8")]
    steps = [r["step"] for r in rows if r["kind"] == "step"]
    replies = [r["msg"] for r in rows if r["kind"] == "msg" and r["msg"].get("role") != "owner"]
    post = next((r for r in rows if r["kind"] == "post_returned"), {})
    end = next((r for r in rows if r["kind"] == "end"), {})
    failed = [s.get("text", "") for s in steps if s.get("ok") is False and not re.search(r"Not run", s.get("text", ""))]
    refused = [s.get("text", "") for s in steps if s.get("ok") is False and re.search(r"Not run", s.get("text", ""))]
    reply = replies[-1].get("text", "") if replies else ""
    drv[t["label"]] = dict(
        wall=end.get("elapsed_s"),
        post=post.get("status"),
        stops=sum(1 for r in rows if r["kind"] == "pressing_stop"),
        failed=failed,
        refused=refused,
        reply=reply,
        closing=bool(CLOSE.search(reply)),
        session=end.get("session_id"),
        before=next((r.get("session_id") for r in rows if r["kind"] == "before"), None),
    )

# ------------------------------------------------------------------ guard notices (decrypted by the node's CLI)
guards = {}
for e in (load_json("guards.json", {}) or {}).get("events", []):
    p = e.get("payload") or {}
    guards[e["seq"]] = (p.get("kind"), p.get("detail", ""), e.get("turn_id"))

# ------------------------------------------------------------------ ledger timeline (sizes only) per turn
ledger = {}
lp = os.path.join(RUN, "ledger.jsonl")
if os.path.exists(lp):
    for l in open(lp, encoding="utf-8"):
        l = l.strip()
        if l.startswith("{"):
            d = json.loads(l)
            ledger[d["turn_id"]] = d.get("events", [])


def ledger_turn(turn_id):
    """requests (secret.used by missioner) and how each ended, loop guard cuts and what followed them (stall38 + after_guard)."""
    ev = ledger.get(turn_id) or []
    i0 = next((i for i, e in enumerate(ev) if e[2] == "user_msg"), 0)
    iend = next((i for i, e in enumerate(ev) if e[2] == "turn_outcome"), len(ev) - 1)
    ev = ev[i0 : iend + 1]
    is_req = lambda e: e[2] == "secret.used" and e[3] == "missioner"
    is_loop = lambda e: e[2] == "guard_notice" and guards.get(e[0], (None,))[0] == "loop"
    out = dict(requests=0, ok=0, guard=0, cut120=0, lost=0, guards=[], wall=None)
    for i, e in enumerate(ev):
        if not is_req(e):
            continue
        out["requests"] += 1
        j = next((j for j in range(i + 1, len(ev)) if ev[j][2] in ("usage", "turn_outcome") or is_loop(ev[j]) or is_req(ev[j])), None)
        if j is None:
            out["lost"] += 1
            continue
        dt = tsec(ev[j][1]) - tsec(e[1])
        if ev[j][2] == "usage":
            out["ok"] += 1
        elif is_loop(ev[j]):
            out["guard"] += 1
        elif dt >= 100:
            out["cut120"] += 1
        else:
            out["lost"] += 1
    for i, e in enumerate(ev):
        if not is_loop(e):
            continue
        chain = []
        for s in ev[i + 1 :]:
            if is_req(s) or s[2] in ("turn_outcome", "guard_notice"):
                break
            if s[2] in ("usage", "assistant_msg", "tool_call", "pane_action", "tool_result"):
                chain.append(s[2])
        detail = guards[e[0]][1]
        kept = "kept" in detail
        cont = chain[:2] == ["usage", "assistant_msg"] and chain.count("tool_call") >= 1
        out["guards"].append(dict(seq=e[0], detail=detail, kept=kept, continued=cont))
    if ev:
        out["wall"] = round(tsec(ev[-1][1]) - tsec(ev[0][1]), 1)
    return out


led = {t["label"]: ledger_turn(t.get("turn_id")) for t in TURNS}

# ------------------------------------------------------------------ stored session (decrypted by the node's CLI)
sess = load_json("session.json", {}) or {}
msgs = [m for m in sess.get("messages", []) if m.get("ts", "") >= START[:19]]
stored = {t["label"]: dict(replies=[], acts=[]) for t in TURNS}
cur = None
pending = list(TURNS)
for m in msgs:
    if m.get("kind") == "user_msg":
        text = json.dumps(m.get("content"), ensure_ascii=False)
        hit = next((t for t in pending if json.dumps(t["text"], ensure_ascii=False)[1:-1] in text), None)
        cur = hit["label"] if hit else None
        if hit:
            pending.remove(hit)
        continue
    if m.get("kind") != "assistant_msg" or cur is None:
        continue
    c = m.get("content") or []
    calls = [b for b in c if b.get("type") == "toolCall"]
    idx = [i for i, b in enumerate(c) if b.get("type") == "toolCall"]
    text = "\n".join(b.get("text", "") for b in c if b.get("type") == "text")
    after = bool(idx) and any(b.get("type") == "text" and b.get("text", "").strip() for b in c[idx[0] + 1 :])
    keys = [json.dumps(b.get("arguments"), sort_keys=True) for b in calls]
    stored[cur]["replies"].append(dict(ts=m.get("ts"), calls=len(calls), after=after, junk=bool(JUNK.search(text)), dup=len(keys) != len(set(keys)), textlen=len(text)))
    for b in calls:
        a = b.get("arguments") or {}
        if b.get("name") == "pane_act" and a.get("kind") in ("click", "type", "key"):
            stored[cur]["acts"].append(dict(kind=a.get("kind"), ref=a.get("ref"), text=a.get("text"), key=a.get("key"), submit=a.get("submit")))


def consecutive_identical_types(acts):
    n = 0
    for x, y in zip(acts, acts[1:]):
        if x["kind"] == y["kind"] == "type" and x["ref"] == y["ref"] and x["text"] == y["text"]:
            n += 1
    return n


def place_flow(acts, place):
    """K46 per place: typed, then Enter (submit or key Enter) before the next click, then a list click."""
    for i, a in enumerate(acts):
        if a["kind"] == "type" and place.lower() in str(a["text"] or "").lower():
            rest = acts[i + 1 :]
            nxt = next((k for k, b in enumerate(rest) if b["kind"] in ("click", "type")), len(rest))
            enter = bool(a["submit"]) or any(b["kind"] == "key" and str(b["key"]).lower() == "enter" for b in rest[:nxt])
            click = nxt < len(rest) and rest[nxt]["kind"] == "click"
            return dict(typed=True, enter=enter, click=click)
    return dict(typed=False, enter=False, click=False)


def turn_done(t):
    d = drv[t["label"]]
    if t["kind"] == "route":
        return bool(ROUTE_FOUND.search(d["reply"])) and not d["closing"]
    acts = stored[t["label"]]["acts"]
    f = place_flow(acts, t["places"][0])
    return f["typed"] and (f["enter"] or f["click"]) and t["places"][0].lower() in d["reply"].lower() and not d["closing"]


# ------------------------------------------------------------------ the table
rows = []
for t in TURNS:
    L = t["label"]; d = drv[L]; g = led[L]; s = stored[L]
    flows = [place_flow(s["acts"], p) for p in t["places"]] if t["kind"] == "route" else []
    rows.append(dict(
        label=L, kind=t["kind"], wall=d["wall"], finished=d["post"] == 200 and d["stops"] == 0 and bool(d["reply"]),
        done=turn_done(t), closing=d["closing"], stops=d["stops"], requests=g["requests"], ok=g["ok"], guard=g["guard"],
        cut120=g["cut120"], lost=g["lost"], guards_bad=sum(1 for x in g["guards"] if not (x["kept"] and x["continued"])),
        failed=len(d["failed"]), refused=len(d["refused"]), replies=len(s["replies"]),
        calls=",".join(str(r["calls"]) for r in s["replies"]), maxcalls=max([r["calls"] for r in s["replies"]] or [0]),
        junk=sum(1 for r in s["replies"] if r["junk"] or r["after"]), dup_type=consecutive_identical_types(s["acts"]),
        dup_reply=sum(1 for r in s["replies"] if r["dup"]),
        enter=all(f["enter"] for f in flows) if flows else None, listclick=all(f["click"] for f in flows) if flows else None,
    ))

hdr = "turn  kind    wall_s fin done close stop req ok guard cut120 lost guard_bad fail refused replies max junk dup_type enter list"
print(hdr)
for r in rows:
    yn = lambda v: "-" if v is None else ("yes" if v else "NO")
    print(f"{r['label']:5} {r['kind']:7} {r['wall'] or 0:6.0f} {yn(r['finished']):3} {yn(r['done']):4} {r['closing']!s:5} {r['stops']:4} "
          f"{r['requests']:3} {r['ok']:2} {r['guard']:5} {r['cut120']:6} {r['lost']:4} {r['guards_bad']:9} {r['failed']:4} {r['refused']:7} "
          f"{r['replies']:7} {r['maxcalls']:3} {r['junk']:4} {r['dup_type']:8} {yn(r['enter']):5} {yn(r['listclick'])}")

routes = [r for r in rows if r["kind"] == "route"]
searches = [r for r in rows if r["kind"] == "search"]
all_replies = sum(r["replies"] for r in rows)
sessions = {drv[t["label"]]["session"] for t in TURNS} | {drv[t["label"]]["before"] for t in TURNS}
tot = lambda k: sum(r[k] for r in rows)
print()
print(f"session(s): {', '.join(sorted(str(x) for x in sessions))} | model requests {tot('requests')}: {tot('ok')} answered whole, "
      f"{tot('guard')} guard-cut, {tot('cut120')} cut at 120 s, {tot('lost')} lost | stored replies {all_replies}, max calls in one reply "
      f"{max([r['maxcalls'] for r in rows] or [0])}, replies with identical calls {tot('dup_reply')} | total wall {sum(r['wall'] or 0 for r in rows):.0f} s")

# ------------------------------------------------------------------ criteria (README.md, each with its baseline source)
n_turns = len(rows)
crit = [
    ("all turns finish", f"{sum(r['finished'] for r in rows)}/{n_turns}", all(r["finished"] for r in rows)),
    ("routes found", f"{sum(r['done'] for r in routes)}/{len(routes)}", all(r["done"] for r in routes)),
    ("searches done", f"{sum(r['done'] for r in searches)}/{len(searches)}", all(r["done"] for r in searches)),
    ("closing lines", str(sum(r["closing"] for r in rows)), not any(r["closing"] for r in rows)),
    ("stops by the driver", str(tot("stops")), tot("stops") == 0),
    ("model requests cut at 120 s", str(tot("cut120")), tot("cut120") == 0),
    ("model requests lost", str(tot("lost")), tot("lost") == 0),
    ("ledger read for every turn", f"{sum(1 for t in TURNS if ledger.get(t.get('turn_id')))}/{n_turns}", all(ledger.get(t.get("turn_id")) for t in TURNS)),
    ("stored replies with junk or text after a call", f"{tot('junk')} of {all_replies}", tot("junk") == 0 and all_replies > 0),
    ("identical consecutive type calls", str(tot("dup_type")), tot("dup_type") == 0),
    ("guard cuts kept and continued", f"{tot('guard') - tot('guards_bad')}/{tot('guard')}", tot("guards_bad") == 0),
    ("failed page steps per turn (max <= 3)", str(max([r["failed"] for r in rows] or [0])), max([r["failed"] for r in rows] or [0]) <= 3),
    ("longest turn (< 180 s)", f"{max([r['wall'] or 0 for r in rows] or [0]):.0f} s", max([r["wall"] or 0 for r in rows] or [0]) < 180),
    ("one session, no New chat", ", ".join(sorted(str(x) for x in sessions)), len(sessions) == 1),
]
warn = [("K46 route turns with type > Enter > list click (WARN only)", f"{sum(1 for r in routes if r['enter'] and r['listclick'])}/{len(routes)} "
         f"(list click {sum(1 for r in routes if r['listclick'])}/{len(routes)})", all(r["enter"] and r["listclick"] for r in routes))]
print()
for name, val, ok in crit:
    print(f"  {'pass' if ok else 'FAIL'}  {name}: {val}")
for name, val, ok in warn:
    print(f"  {'pass' if ok else 'WARN'}  {name}: {val}")
for r, t in zip(rows, TURNS):
    d = drv[t["label"]]
    for f in d["failed"]:
        print(f"    {t['label']} failed step: {f[:160]}")
    for f in d["refused"]:
        print(f"    {t['label']} refused (not a page step): {f[:160]}")
    if not r["done"] or r["closing"]:
        print(f"    {t['label']} reply: {d['reply'][:300]!r}")
ok = all(c[2] for c in crit)
print()
print("PASS" if ok else "FAIL", "(warnings: %d)" % sum(1 for w in warn if not w[2]))
sys.exit(0 if ok else 1)
