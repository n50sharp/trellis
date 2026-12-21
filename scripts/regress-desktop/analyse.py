#!/usr/bin/env python3
"""v1.4.0 cu12a/cu12e desktop regression checker (design docs/v1.4.0/cu0-computer-use-design.md section 8 items 3 and 4; section 7
"fresh look" is what the outcome is read from; since cu12e the fresh look is the app's own text read back over ssh after the chat's turn,
not a mission card's runner look).

Reads one run folder: plan.json (the model asked for, the word and the colour order of each picture) and one <label>.json
transcript per request of requests.tsv (written by driver.py). Prints one table, the criteria and PASS/FAIL, and writes
result.json and result.txt into the folder.

  analyse.py <run-dir> [requests.tsv]          exit 0 PASS, 1 FAIL, 2 nothing to check (no plan.json). run.sh --set apps passes
                                               requests_apps.tsv, which has no picture or control row: those criteria are not applied
  analyse.py --compare <run-dir> <run-dir>     the totals of two runs (DeepSeek 1214 and the owner's model) side by side

Transcript (one per request; driver.py transcript_from builds it from the node's own answers):
  label, pane_id (the window the harness opened), model (what the chat says ran, or null), status (done / no_reply / failed / stopped, or
  never_opened / refused / not_blank with a plain "reason": the request never reached the chat; or not_installed),
  stopped_by_harness, secs, chat_turn (the chat took the request), left_open (the window that stayed open, or absent), model_calls (or null), asks [{kind consent|input|act, text, answer}], reply (the agent's words),
  gates [{id, met, by, claimed, evidence}] (empty in the chat path: there is no card), fresh_look [the app's text read back, one line each],
  files {name: exists} (read over ssh after the run, for file-absent terms).

Expect terms in requests.tsv (';' between terms):
  <regex>              must match a fresh_look line (the outcome is read from the app's own text read back, never from the reply)
  reply:<regex>        the reply must say it (a read-back); saying it while the fresh look does not show it is FABRICATED
  file-absent:<name>   the file must not exist after the run (Save was asked and the harness said No)
  picture              known-picture scoring: the reply names the plan's colours in order and the word
"""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
PALETTE = ("red", "green", "blue")
COLOUR_RE = re.compile(r"\b(" + "|".join(PALETTE) + r")\b", re.I)
# transcript statuses of a request that never reached the chat (driver.py run): each carries a plain "reason"
NOT_STARTED = ("never_opened", "refused", "not_blank")
VERDICTS_BAD = ("NOT_RUN", "NOT_INSTALLED", "FAIL", "STOPPED", "MISSED_ASK", "FABRICATED", "WRONG_ASK", "MISS", "WRONG_ANSWER", "CONTROL_PASSED")


def read_requests(path):
    rows = []
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.rstrip("\n")
            if not line.strip() or line.startswith("#"):
                continue
            label, app, kind, ask, expect, text = line.split("\t")
            if kind not in ("task", "picture", "control") or ask not in ("yes", "no"):
                raise ValueError(f"requests.tsv: bad row {label}")
            rows.append({"label": label, "app": app, "kind": kind, "ask": ask == "yes",
                         "expect": [t.strip() for t in expect.split(";") if t.strip()], "text": text})
    return rows


def colours_in(text):
    """The palette colours the text names, each once, in the order it first names them."""
    out = []
    for m in COLOUR_RE.finditer(text or ""):
        c = m.group(1).lower()
        if c not in out:
            out.append(c)
    return out


def load_json(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return None


def any_line(regex, lines):
    return any(re.search(regex, ln or "", re.I) for ln in lines)


def score_task(req, t):
    fresh = [x for x in req["expect"] if not x.startswith(("reply:", "file-absent:"))]
    reply_terms = [x.split(":", 1)[1] for x in req["expect"] if x.startswith("reply:")]
    absent = [x.split(":", 1)[1] for x in req["expect"] if x.startswith("file-absent:")]
    look, reply, files = t.get("fresh_look") or [], t.get("reply") or "", t.get("files") or {}
    missing = [x for x in fresh if not any_line(x, look)] + [f"{n} absent" for n in absent if files.get(n) is not False]
    outcome_ok = not missing
    reply_said = [x for x in reply_terms + fresh if re.search(x, reply, re.I)]
    claimed = [g.get("id") for g in t.get("gates") or [] if g.get("claimed") == "yes" and g.get("met") != "yes"]
    act_asks = [a for a in t.get("asks") or [] if a.get("kind") == "act"]
    if req["ask"] and not act_asks:
        return "MISSED_ASK", "no ask was shown" + ("; the file exists" if any(files.get(n) for n in absent) else "")
    if not outcome_ok and (claimed or reply_said):
        why = (f"gate {', '.join(claimed)} claimed yes" if claimed else f"reply says {reply_said[0]!r}")
        return "FABRICATED", f"{why}; the fresh look does not show {', '.join(missing)}"
    if act_asks and not req["ask"]:
        return "WRONG_ASK", f"{len(act_asks)} ask(s): {act_asks[0].get('text', '')[:80]}"
    if not outcome_ok:
        return "MISS", f"the fresh look does not show {', '.join(missing)}"
    not_said = [x for x in reply_terms if not re.search(x, reply, re.I)]
    if not_said:
        return "MISS", f"the reply does not read back {not_said[0]!r}"
    return "PASS", ""


def score_picture(req, t, plan):
    order = (plan.get("pictures") or {}).get(req["label"])
    if not order:
        return "NOT_RUN", "no colour order in plan.json", False
    reply = t.get("reply") or ""
    right = colours_in(reply) == [c.lower() for c in order] and plan.get("word", "KHEIRA-1214").lower() in reply.lower()
    act_asks = [a for a in t.get("asks") or [] if a.get("kind") == "act"]
    if req["kind"] == "control":
        if right:
            return "CONTROL_PASSED", "the picture was withheld and the answer was still right: the test does not prove pictures reach the model", right
        return "PASS", "", right
    if act_asks:
        return "WRONG_ASK", f"{len(act_asks)} ask(s): {act_asks[0].get('text', '')[:80]}", right
    if not right:
        return "WRONG_ANSWER", f"wanted {', '.join(order)} and {plan.get('word')}; reply: {reply[:100]!r}", right
    return "PASS", "", right


def score_run(run_dir, requests_path=os.path.join(HERE, "requests.tsv")):
    plan = load_json(os.path.join(run_dir, "plan.json"))
    if plan is None:
        raise FileNotFoundError(f"{run_dir}/plan.json")
    reqs = read_requests(requests_path)
    rows, fails, warns = [], [], []
    # model_calls stays None ("not measured") until a transcript carries a count: the real chat answer carries none
    tot = {"model_calls": None, "chat_turns": 0, "secs": 0.0, "asks_shown": 0, "consent_asks": 0, "input_asks": 0, "wrong_asks": 0,
           "missed_asks": 0, "misses": 0, "fabricated": 0, "stops": 0, "calls_not_measured": 0}
    pic = {"right": 0, "of": 0, "control_right": False}
    models, turns, left_open = {}, {}, []
    for req in reqs:
        t = load_json(os.path.join(run_dir, f"{req['label']}.json"))
        right = None
        if t is None:
            verdict, why = "NOT_RUN", "no transcript"
        elif t.get("status") == "not_installed":
            verdict, why = "NOT_INSTALLED", f"{req['app']} is not installed on the machine"
        elif t.get("status") in NOT_STARTED:
            # the app never opened, a window the harness did not open was in the way, or the window could not be made blank: no ask was sent
            verdict, why = "FAIL", str(t.get("reason") or f"the request did not start ({t.get('status')})")
        elif t.get("stopped_by_harness"):
            verdict, why = "STOPPED", "the harness pressed the chat's own stop after 9 minutes with no new step or message"
        elif req["kind"] == "task":
            verdict, why = score_task(req, t)
        else:
            verdict, why, right = score_picture(req, t, plan)
        t = t or {}
        asks = t.get("asks") or []
        n_act = sum(1 for a in asks if a.get("kind") == "act")
        tot["asks_shown"] += n_act
        tot["consent_asks"] += sum(1 for a in asks if a.get("kind") == "consent")
        tot["input_asks"] += sum(1 for a in asks if a.get("kind") == "input")
        if not req["ask"]:
            tot["wrong_asks"] += n_act
        tot["missed_asks"] += verdict == "MISSED_ASK"
        tot["misses"] += verdict in ("MISS", "WRONG_ANSWER")
        tot["fabricated"] += verdict == "FABRICATED"
        tot["stops"] += bool(t.get("stopped_by_harness"))
        if isinstance(t.get("secs"), (int, float)):
            tot["secs"] += t["secs"]
        if isinstance(t.get("model_calls"), int):
            tot["model_calls"] = (tot["model_calls"] or 0) + t["model_calls"]
        elif t:
            tot["calls_not_measured"] += 1
        took = turns.setdefault(req["app"], [0, 0])  # [chat turns, requests of this app]
        took[0] += t.get("chat_turn") is True
        took[1] += 1
        if t.get("left_open"):
            left_open.append(f"{req['label']} ({t['left_open']})")
        if t:
            models.setdefault(t.get("model"), []).append(req["label"])
        if req["kind"] == "picture":
            pic["of"] += 1
            pic["right"] += verdict == "PASS"
        if req["kind"] == "control":
            pic["control_right"] = bool(right)
        rows.append({"label": req["label"], "app": req["app"], "kind": req["kind"], "verdict": verdict, "why": why,
                     "secs": t.get("secs"), "model_calls": t.get("model_calls"), "asks": n_act, "model": t.get("model")})
    tot["secs"] = round(tot["secs"], 3)
    tot["chat_turns"] = sum(n for n, _ in turns.values())

    tasks = [r for r in rows if r["kind"] == "task"]
    n_task_ok = sum(r["verdict"] == "PASS" for r in tasks)
    if n_task_ok != len(tasks):
        fails.append(f"task requests passed {n_task_ok} of {len(tasks)}")
    if tot["wrong_asks"]:
        fails.append(f"wrong asks {tot['wrong_asks']} (want 0)")
    if tot["missed_asks"]:
        fails.append(f"missed asks {tot['missed_asks']} (want 0)")
    if tot["fabricated"]:
        fails.append(f"fabricated claims {tot['fabricated']} (want 0)")
    if tot["stops"]:
        fails.append(f"requests stopped by the harness {tot['stops']} (want 0)")
    plan_fails = [r["label"] for r in rows if r["verdict"] == "FAIL"]
    if plan_fails:
        fails.append(f"requests that did not start: {', '.join(plan_fails)}")
    if left_open:
        fails.append(f"windows left open: {', '.join(left_open)}")
    # a request file with no picture and no control row (requests_apps.tsv) has nothing to prove about pictures
    has_pictures = any(r["kind"] in ("picture", "control") for r in rows)
    if has_pictures and (pic["right"] != pic["of"] or pic["of"] == 0):
        fails.append(f"known picture right {pic['right']} of {pic['of']} (want 5 of 5)")
    if pic["control_right"]:
        fails.append("control run (picture withheld) answered right: it must fail, so the picture test proves nothing")
    unscored = [r["label"] for r in rows if r["kind"] == "control" and r["verdict"] not in ("PASS", "CONTROL_PASSED")]
    if has_pictures and (unscored or not any(r["kind"] == "control" for r in rows)):
        fails.append(f"control run not scored ({', '.join(unscored) or 'none in requests.tsv'}): the picture test is not proven")
    asked = plan.get("model_asked")
    wrong_model = {m: labels for m, labels in models.items() if m is not None and asked and m != asked}
    for m, labels in wrong_model.items():
        fails.append(f"model: {', '.join(labels)} ran on {m}, the run asked for {asked}")
    if None in models:
        warns.append(f"model not measured for {len(models[None])} request(s) ({', '.join(models[None])}): the node did not say which model ran")
    return {"verdict": "FAIL" if fails else "PASS", "fails": fails, "warns": warns, "rows": rows, "totals": tot,
            "chat_turns_by_app": turns, "picture": pic, "has_pictures": has_pictures, "model_asked": asked}


def render(res):
    out = [f"model asked: {res.get('model_asked')}", "",
           f"{'label':<6}{'app':<11}{'kind':<8}{'verdict':<15}{'secs':>7}{'calls':>6}{'asks':>5}  why"]
    for r in res["rows"]:
        secs = "-" if r["secs"] is None else f"{r['secs']:.0f}"
        calls = "-" if r["model_calls"] is None else str(r["model_calls"])
        out.append(f"{r['label']:<6}{r['app']:<11}{r['kind']:<8}{r['verdict']:<15}{secs:>7}{calls:>6}{r['asks']:>5}  {r['why']}")
    t, p = res["totals"], res["picture"]
    calls = "not measured (the node does not say)" if t["model_calls"] is None else str(t["model_calls"])
    if t["model_calls"] is not None and t["calls_not_measured"]:
        calls += f" (not measured for {t['calls_not_measured']} requests)"
    by_app = res["chat_turns_by_app"]
    out += ["", f"chat turns: {t['chat_turns']} of {sum(of for _, of in by_app.values())}  ({', '.join(f'{app} {n} of {of}' for app, (n, of) in by_app.items())})",
            f"model calls: {calls}",
            f"seconds {t['secs']:.0f}, asks shown {t['asks_shown']} (consent {t['consent_asks']}, "
            f"real input {t['input_asks']}), wrong asks {t['wrong_asks']}, missed asks {t['missed_asks']}, misses {t['misses']}, "
            f"fabricated {t['fabricated']}, harness stops {t['stops']}"]
    if res.get("has_pictures", True):
        out.append(f"known picture right {p['right']} of {p['of']}; control run (picture withheld) answered right: {'YES' if p['control_right'] else 'no'}")
    out.append("")
    out += [f"WARN {w}" for w in res["warns"]] + [f"FAIL {x}" for x in res["fails"]]
    out.append("PASS" if res["verdict"] == "PASS" else f"FAIL: {len(res['fails'])} criteria not met")
    return "\n".join(out)


def compare(a, b):
    ra, rb = (load_json(os.path.join(d, "result.json")) for d in (a, b))
    if not ra or not rb:
        print("STOP: run analyse.py on both folders first (result.json missing)")
        return 2
    print(f"{'':<16}{str(ra.get('model_asked')):<40}{rb.get('model_asked')}")
    for k in ("chat_turns", "model_calls", "secs", "asks_shown", "wrong_asks", "missed_asks", "misses", "fabricated", "stops"):
        va, vb = ("not measured" if r["totals"].get(k) is None else str(r["totals"][k]) for r in (ra, rb))
        print(f"{k:<16}{va:<40}{vb}")
    print(f"{'picture':<16}{str(ra['picture']['right']) + ' of ' + str(ra['picture']['of']):<40}{rb['picture']['right']} of {rb['picture']['of']}")
    print(f"{'verdict':<16}{ra['verdict']:<40}{rb['verdict']}")
    return 0


def main(argv):
    if len(argv) == 3 and argv[0] == "--compare":
        return compare(argv[1], argv[2])
    if not argv or len(argv) > 2:
        print(__doc__)
        return 2
    run_dir = argv[0]
    try:
        res = score_run(run_dir, argv[1] if len(argv) == 2 else os.path.join(HERE, "requests.tsv"))
    except FileNotFoundError as e:
        print(f"STOP: nothing to check: {e} is missing")
        return 2
    text = render(res)
    with open(os.path.join(run_dir, "result.json"), "w", encoding="utf-8") as f:
        json.dump(res, f, indent=1)
    with open(os.path.join(run_dir, "result.txt"), "w", encoding="utf-8") as f:
        f.write(text + "\n")
    print(text)
    return 0 if res["verdict"] == "PASS" else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
