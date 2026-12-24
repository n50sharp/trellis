"""Kheira v1.4.7 cards: five ideas taken from NVIDIA NOCA, plus nc6 which completes nc1 (docs/v1.4.7/README.md). BUILD ONLY, no install (Cheng 23 Dec 2026).

Same structure, owner-locked tier/lane rules and checks as scripts/v140_cards.py. DRY RUN by default.
Usage: python3 scripts/v147_cards.py [--wave=N] [--only=k,k] [--md] [--body=key]     dry run (checks + table)
       python3 scripts/v147_cards.py --create --wave=N [--only=k]                    create ONE wave (orchestrator only)
"""
import fnmatch, json, os, re, subprocess, sys

REPO = "/home/ngom/fleet-workspaces/trellis-harness/trellis"
CARDS_TXT = "/home/ngom/trellis-demo/.deploy/1.4.7/cards.txt"
HOLD_TXT = os.path.join(REPO, "docs/v1.4.7/hold-create.txt")
ARGS = list(sys.argv[1:])
CREATE = "--create" in ARGS
P = "aux/packages"
AT, AR, MI, MS = f"{P}/tools/src/", f"{P}/agent-runtime/src/", f"{P}/mission/src/", f"{P}/mission/static/"
AN, PD, CTX = f"{P}/aux-node/src/", f"{P}/pane/src/desktop/", f"{P}/context/src/"
LEARN = ".trail/learnings/**"
D = "docs/v1.4.7/"
DESIGN = D + "README.md"
F = "/home/ngom/.local/bin/kheira-accept"
FACTORY = ("t3-claude", "t3-agy")
SUBSCRIBE = ["hermes", "kanban", "--board", "trellis-harness", "notify-subscribe", "--platform", "telegram",
             "--chat-id=" + os.environ["KHEIRA_TG_CHAT"], "--thread-id", "27249", "--user-id", os.environ["KHEIRA_TG_USER"], "--chat-type", "group",
             "--delivery-mode", "notify+wake"]
FIELD_TOKENS = re.compile(r"\b(?:accept|owns|budget|harness|spec|repo|base):")
MAX_BODY = 6500
KINDS = ("fix", "diagnosis", "design", "build")


def ACC(*pkgs, py=None):
    parts = ([F + " " + " ".join(f"--filter @trellis/{p}" for p in pkgs) + " test"] if pkgs else [])
    parts += [f"python3 -I {py}"] if py else []
    return " && ".join(parts) + " && echo accept-ok"


def DOCACC(path, last="Cards"):
    """Diagnosis/design cards change no product file: the accept checks the findings file has its fixed sections."""
    return (f"test -s {path} && grep -q '^## Evidence' {path} && grep -q '^## Verdict' {path} && grep -q '^## {last}' {path} "
            "&& echo accept-ok")


def TR(*qs):
    return "Find the code with Trail (shell): " + "; ".join(qs) + "."


GO147 = ("OWNER DECISION (Cheng, 23 Dec 2026, verbatim). 'If there are features to take start v1.4.7 with the enhancements and update me in the morning. "
         "Just build but don't install yet'. Applied: port the idea into Kheira's own code; no install, no live desktop run.")


BRIEF = ("Kheira v1.4.7 (ideas from NVIDIA NOCA; install only when Cheng says). Find code with "
         "Trail first (trail ask / callers / skeleton, as shell commands). Tests first. Add a Trail learning with `trail note` (decided / "
         "ruled out / watch out, naming file:line) and stage .trail/learnings in the same commit. No deploy, no install, no push. Commit after "
         "each step. If the work needs a file outside owns, stop and say so in the handoff.")
RULES = ("v1.4.7 RULES (every card). Owner rule 14 Dec: never guess a fix. Say in the handoff, line by line, what is VERIFIED (a run, a log "
         "line, a real response, a test) and what is a guess. Owner rule 12 Dec: every fix ships a test that fails before and passes after; "
         "quote both runs. Plain words in every text the owner sees. The design is " + DESIGN + " (table row = this card, and its last "
         "section); if this body and the design differ, this body wins and you say so.")
DIAG = ("\n\nDIAGNOSIS CARD: change NO product file. Reproduce or measure first, then explain. The findings file has exactly these sections: "
        "'## 1. Question', '## Evidence' (each run: time, stamp dir, the exact lines quoted), '## Verdict' (per question: PROVEN with the "
        "evidence line, or NOT PROVEN and what would prove it), '## Cards' (what the evidence says to change in the v1.4.0 cards, with their "
        "keys, or 'no change'). Raw logs go under the card's folder in docs/v1.4.0/, with no secret, token or owner personal data.")
DIAG17 = DIAG.replace("'## Cards' (what the evidence says to change in the v1.4.0 cards, with their keys, or 'no change')",
                      "'## Fix card proposal' (ONE fix card in the form of scripts/v140_cards.py, with exact owns from git ls-files, or 'no fix needed')")
DESIGNRULE = ("\n\nDESIGN CARD (chiefengineer writes, Reach reviews): read the code first and design to fit it. The file has '## 1. Question', "
              "'## Evidence' (what exists today, file:line), '## Options' (each with cost, risk, rollback), '## Verdict' (the recommendation "
              "and why the others lost; 'OWNER DECIDES' on open points), '## Cards' (the build card(s) in the form of scripts/v140_cards.py, "
              "with EXACT owns paths from git ls-files, never guessed). No product code.")
TAIL = ("RYZEN ONLY (owner rule): tests only through /home/ngom/trellis-demo/ryzen-test.sh <worktree> <packages>; never node --test, pnpm "
        "test or go test on this Linux box, not in a subagent either. effibit01 is never touched (no connection, no plan that needs it) unless "
        "the orchestrator brings Cheng's yes. Never Kheira's own install on Ryzen (no installer, no service restart, no POST /ops/restart). "
        "A builder installs NOTHING on Ryzen (no app, no exe, no package); a missing app is reported, not installed.")
LIVE = ("\n\nLIVE ON RYZEN DESKTOP (one live card at a time, the orchestrator keeps the order; chain cu1, cu2, cu12a, cu12b, cu12c, cu12d, cu12e, cu17a, cu15). Read "
        "docs/spikes/r75-uia-spike.md first (how a helper runs in the owner's session: a one-off /IT scheduled task for TRELLIS_UIA_USER; "
        "ssh ryzen). Tell the orchestrator before and after the run (topic 27249); input spikes move the owner's real mouse, so start one only "
        "when the orchestrator says Cheng is away or agrees. Check first that no other machine runs a mission (GET /mission/api/machines) and "
        "nobody else runs a harness. Work in one scratch folder you remove at the end; start and close only apps you opened; never press a "
        "fleet-wide Stop or restart; never lock the screen yourself; never touch Kheira's service. Do not install: an app that is not on Ryzen "
        "is written down as NOT INSTALLED, no more.")
HELD = "HELD"


def C(**c):
    c.setdefault("after", [])
    c.setdefault("hold", None)
    c.setdefault("live", False)
    c.setdefault("go", None)
    c.setdefault("owner", True)   # every v1.4.0 card is under the owner's 20 Dec direction
    c["cid"] = c["key"]  # accept_dryrun.py (kanban-build-orchestration) reads card["cid"] and body_of(card)
    return c


APPS = ("Notepad, Calculator, Google Earth (the real Google Earth Pro desktop app) and Microsoft Excel")
CARDS = [
 C(key="nc1", kind="fix", who="t3-claude", pts=3, wave=1, go=GO147,
   title="v1.4.7 nc1: a mission goal counts as met only with proof that was really recorded",
   owns=[MI + "judge/turn.ts", MI + "judge/judge.test.ts", LEARN],
   accept=ACC("mission"),
   steps=["Why (PROVEN on main): judgeMission ends a mission done by itself when the judge says met with no proof, with a made-up proof reference, or when the mission has no finding at all. The prompt asks for listed proof; no code checks it.",
          "A met row must name at least one thing recorded for this mission: a proof reference from the findings, or a finding id (some findings carry no picture hash, so the id must count and the prompt must offer it).",
          "A reply that breaks this uses the correction round that exists today: say which goal lacks proof and what may be cited. If the second reply still lacks it, that row becomes unknown with a plain reason and the other rows stay; the mission then waits for the owner as it does today for an unknown row.",
          "Do not judge whether the proof is convincing, do not add a model call beyond today's two, and leave the owner's own confirm and override untouched."],
   test="four cases, red on main where they should be (quote): real reference and finding id end the mission done; no proof, a made-up reference and no findings do not; a corrected second reply does",
   out="the runner's own step checks, missions without goals (nc2), the owner's confirm and override."),

 C(key="nc2", kind="fix", who="t3-claude", pts=3, wave=1, go=GO147,
   title="v1.4.7 nc2: the mission report no longer says 'Objective met' when nothing was checked",
   owns=[AN + "overlord_judge.ts", AN + "judge_auto.test.ts", AN + "missions_report.test.ts", MI + "kanban/report.ts", MI + "kanban/report.test.ts", LEARN],
   accept=ACC("mission", "aux-node"),
   steps=["Why (SEEN LIVE, 1.4.6 full test, mission-cards): the card was accepted as 'not fully checked', the mission had no goals, and the report still said 'Objective met.'",
          "The verdict line must say what is known. All goals judged met: as today. Finished without goals, or with a step or card that was not fully checked: finished, and plainly that it was not checked or what was not fully checked. Confirmed by the owner: as today.",
          "Only the words change. The mission still ends done by itself, no new question, no new state, and the machine-readable met field keeps its meaning for its readers (find them with trail callers first).",
          "The same words after a restart, when the report is rebuilt from the ledger."],
   test="red on main (quote): no goals and all checked, no goals and one card not fully checked, goals all met, owner confirmed, each after a restart too",
   out="how steps and cards are checked, the judge (nc1), the chat layout."),

 C(key="nc4", kind="fix", who="t3-claude", pts=3, wave=1, go=GO147,
   title="v1.4.7 nc4: a click or typing whose answer got lost is looked at before it is tried again",
   owns=[PD + "helper.ts", PD + "helper.test.ts", PD + "driver.ts", PD + "driver.test.ts", PD + "types.ts", AT + "app_op.ts", AT + "app_op.test.ts", LEARN],
   accept=ACC("pane", "tools"),
   steps=["Why (read in the code, not seen live): when the desktop helper does not answer a click, typing or a control action in time, or the link drops after the request was written, the agent gets a plain failure, and app_op even names the next way to try. The act may have happened, so a second Send or Save can happen twice.",
          "Tell the two cases apart: surely not sent (refused before sending) stays as it is. Possibly done gets its own answer: it may have happened, take a new desktop_snapshot and check before doing it again. No 'next rung' line on it.",
          "After such an answer the kept picture and refs of that window are dropped, as after a delivered act, so the agent has to look first. A lost answer to a read or a picture stays a normal failure.",
          "app_op: the same for a learned desktop operation that changes something. Never repeat an act by itself.",
          "ORCHESTRATOR DECISION (24 Dec, after review 1): the helper's limit for the act request MAY be shortened below the tool's 60 s (30 s, as input has), so the 'may have happened' answer reaches the agent before the tool gives up. Count the looks before the act too: if the sum can still pass 60 s, desktop_act and app_op answer it themselves just before their own limit. One test with the real limits and a silent invoke, through the tool. For a lost typing answer drop the words 'did not go through'."],
   test="red on main (quote): a helper that never answers a click, one that closes the link after the request was written, one that refuses before sending, and one that never answers a snapshot",
   out="web page actions, the helper script (.ps1), time limits other than the act limit of the last step, any live Ryzen desktop run."),

 C(key="nc5", kind="fix", who="t3-claude", pts=3, wave=2, go=GO147,
   title="v1.4.7 nc5: a list or object a model sends as text reaches the tool as a list or object",
   owns=[AR + "arg_text.ts", AR + "arg_text.test.ts", AR + "model_call.ts", AR + "model_call.test.ts", AR + "loop.ts", LEARN],
   accept=ACC("agent-runtime"),
   steps=["Why (PROVEN with the argument check in main; not found in a saved run): an object sent as text is refused, and a list sent as text is worse: it passes as ONE item holding the raw text, so the tool works on the wrong thing.",
          "Before the argument check runs, decode a text value only when the tool's own schema wants a list or object at that place and does not also allow text there, and only when the whole text is valid JSON of the wanted kind. Everything else stays exactly as the model sent it.",
          "Reference: NOCA agent/src/noca_agent/argument_repair.py (Apache-2.0). Write it fresh for our schemas; keep it small. Note in the log that a value was decoded and its path, never its content.",
          "It must run on the real path every tool call takes, before approvals look at the arguments, so what is approved is what runs. One test goes through that path."],
   test="red on main (quote): object as text, list as text, nested, text that only looks like JSON in a text field, a field that allows both, broken JSON",
   out="mending broken JSON, changing tool schemas, the vendored pi package."),

 C(key="nc6", kind="fix", who="t3-claude", pts=3, wave=2, after=["nc1", "nc2"], go=GO147,
   title="v1.4.7 nc6: confirmed steps and accepted cards count as proof when a mission's goals are checked",
   owns=[AN + "overlord_judge.ts", AN + "judge_auto.test.ts", MI + "judge/turn.ts", MI + "judge/judge.test.ts", MI + "judge/index.ts", MI + "judge/work_proof.ts", LEARN],
   accept=ACC("mission", "aux-node"),
   steps=["Why (read in the code by the orchestrator): judgeMission sees only mission_finding rows. The tool text tells agents a finding is never needed to finish a step, so a mission whose steps or cards all went well can have none. Since nc1 every goal of such a mission turns unknown and it waits for the owner. The plan rule is: no new question in a normal run. First a test that shows it on main; if it does not happen, stop and say so.",
          "Give the judge, beside the findings, what the runner itself confirmed in this run: each step with confirmed true and its evidence line, and each accepted card with its answer fields and its gates that were met. Each has a stable id the judge can cite, listed in the prompt like a finding.",
          "Say in the prompt how sure it is: a step with doubt or lenient, and a card or gate that was not fully checked, is listed as 'not fully checked' and may not be the only proof of a met goal. Skipped, failed and superseded work is not listed. Only the current run counts, not an earlier run of the mission.",
          "The nc1 rule stays: a met goal must cite a listed id. The same after a restart of the main machine (step results and card results are rebuilt from the ledger). No extra model call; keep the list short with a cap and say so when lines were left out."],
   test="red on main (quote): goals and confirmed steps with no finding end the mission done; the same with an accepted card; a goal citing only a doubtful step stays unknown; an earlier run's step cannot be cited; after a restart",
   out="how steps and cards are checked, the report's words (nc2), the finding tool, any live Ryzen run."),

 C(key="nc3", kind="fix", who="t3-claude", pts=5, wave=3, after=["nc2", "nc6"], go=GO147,
   title="v1.4.7 nc3: after a machine drops out, a mission goes on from its step and does not start over",
   owns=[AN + "fleet.ts", AN + "fleet.test.ts", AN + "overlord_judge.ts", AN + "overlord_chat.ts", AN + "missions.ts", AN + "missions.test.ts", MI + "card/accept.ts", MI + "card/*.test.ts",
         MI + "plan/resume.ts", MI + "plan/*.test.ts", MI + "runner/turn_text.ts", MI + "runner/run.ts", MI + "runner/step_loop.ts", MI + "runner/card_loop.ts", MI + "runner/resume_drop.test.ts",
         P + "/fleet/src/dispatch/**", LEARN],
   accept=ACC("mission", "fleet", "aux-node"),
   steps=["Why (read in the code, not seen live): when a machine stops renewing its task, reclaim.ts puts the task back and it goes out with its first body. The steps already done run again from step 1, with their real clicks. First write a test that shows this on main; if it does not happen, stop and say so.",
          "The main machine already hears 'Step N of M' for every task and Continue already sends resume_from_step. Use those two: a task that goes out again after a drop starts at the step that was running. Known after a restart of the main machine too.",
          "The step that was running may have been done, half done or not started. The agent is told that in plain words and looks at the app first; it repeats only what is missing. Finished steps are not repeated.",
          "A mission card (no steps) that goes out again gets the same warning as a note. The owner sees one plain line: the machine dropped out, going on from step N.",
          "Keep the limit of two tries, the owner's Continue, Retry and Skip, and a first dispatch exactly as they are. An older minion that does not know the new field must still work."],
   test="red on main (quote): drop in step 3 of 5, drop before any step, a card mission, the main machine restarted in between, a second drop, and an old minion",
   out="reconnecting faster, more tries, the judge, any live Ryzen run."),
]


def tier(c):
    # OWNER-LOCKED (Cheng 10, 13 and 18 Dec 2026; do not change without his permission): tier decides the lane and the model.
    # complex (>=5 pts or tier= set) -> t3-claude Opus 5.5; normal (3-4 pts) -> 70% t3-claude Sonnet 5.5, 30% t3-agy; simple (<=2 pts) -> t3-agy.
    return c.get("tier") or ("complex" if c["pts"] >= 5 else "normal" if c["pts"] >= 3 else "simple")


# Cards not yet created get their lane from the owner's rule (all of v1.4.0).
PENDING = {c["key"] for c in CARDS}


def lanes():
    i = 0
    for c in sorted(CARDS, key=lambda c: (c["wave"], c["key"])):
        if c["key"] not in PENDING or c["who"] not in FACTORY:
            continue
        if c.get("lane_fixed"):  # cu19b only: Cheng ordered 'Give the task to agy not claude' (21 Dec 2026); skips the rotation and its counter
            continue
        t = tier(c)
        if t == "simple":
            c["who"] = "t3-agy"
        elif t == "complex":
            c["who"] = "t3-claude"
        else:
            c["who"] = "t3-agy" if i % 10 in (2, 5, 8) else "t3-claude"
            i += 1


def body_of(c):
    head = [f"repo: {REPO}", "owns: " + ", ".join(c["owns"]), "accept: " + c["accept"], "tier: " + tier(c)]
    steps = "\n".join(f"{i}. {s}" for i, s in enumerate(c["steps"], 1))
    after = (("This card starts after: " + ", ".join(c["after"]) + " (merged/done first; build on main as it is then).\n\n") if c["after"] else "")
    extra = (c.get("diag", DIAG) if c["kind"] == "diagnosis" else DESIGNRULE if c["kind"] == "design" else "") + (LIVE if c["live"] else "")
    review = ("Reviewers: chiefengineer and reach (never the author)." if c["who"] != "chiefengineer" else "Reviewer: reach (the author is chiefengineer).")
    g = c["go"] + "\n\n" if c["go"] else ""
    held = ("HELD CARD, created only on the orchestrator's release: " + c["hold"] + "\n\n") if c["hold"] else ""
    return ("\n".join(head) + "\n\n" + BRIEF + "\n\n" + c["title"] + "\n\n" + held + g + after + RULES + extra + "\n\nSteps, in order:\n" +
            steps + "\n\nTest to write first: " + c["test"] + "\n\nOut of scope: " + c["out"] + "\n\n" + review + "\n\n" + TAIL + "\n")


def _overlap(a, b):
    if a == b:
        return True
    for x, y in ((a, b), (b, a)):
        if x.endswith("/**") and (y.startswith(x[:-2]) or y == x[:-3]):
            return True
        if "*" in x and fnmatch.fnmatch(y, x):
            return True
    return False


def ancestors(by, k, acc=None):
    acc = set() if acc is None else acc
    for a in by[k]["after"]:
        if a not in acc:
            acc.add(a)
            ancestors(by, a, acc)
    return acc


def run_card_mod():
    sys.path.insert(0, "/home/ngom/mission-control")
    sys.path.insert(0, "/home/ngom/mission-control/apps/factory-control")
    import run_card  # noqa: E402
    return run_card


def check():
    lanes()
    by = {c["key"]: c for c in CARDS}
    assert len(by) == len(CARDS), "duplicate key"
    rc = run_card_mod()
    warn = []
    for c in CARDS:
        k = c["key"]
        assert c["kind"] in KINDS, k
        # OWNER-LOCKED (Cheng 18 Dec 2026): all work goes to the Software Factory (t3-claude / t3-agy). Only design docs may go to chiefengineer.
        assert c["who"] in FACTORY or (c["who"] == "chiefengineer" and c["kind"] == "design"), (k, "all work goes to the factory")
        assert c["kind"] != "design" or c["who"] == "chiefengineer", (k, "designs are chiefengineer's")
        assert c["pts"] <= 5, (k, "split anything over 5 pts")
        assert all(a in by for a in c["after"]), k
        assert all(by[a]["wave"] < c["wave"] for a in c["after"]), (k, "after must be an earlier wave")
        assert len(c["title"]) <= 118 and c["title"].startswith("v1.4.7 "), (k, len(c["title"]))
        assert c["accept"].endswith("&& echo accept-ok") and "effibit" not in c["accept"], k
        assert LEARN in c["owns"], k
        assert c["go"] and re.search(r"Cheng, 2[0123] Dec 2026", c["go"]), (k, "every card quotes the owner's decisions it applies")
        if c["kind"] in ("diagnosis", "design"):
            prod = [o for o in c["owns"] if o != LEARN and not o.startswith(D)]
            assert not prod, (k, "diagnosis/design owns no product file", prod)
        if c["hold"]:
            assert "INSTALL ONLY ON ORCHESTRATOR REPORT" in "".join(c["steps"]) or k != "cu15", k
        b = body_of(c)
        if len(b) > MAX_BODY:
            warn.append(f"TOO LONG {k}: {len(b)}")
        owns, acc = rc.parse_card_fields(b)
        assert owns == c["owns"] and acc == c["accept"], (k, owns[:3], acc[:60])
        assert rc.resolve_repo(b, "/x") == REPO, k
        assert not FIELD_TOKENS.search(b.split("\n", 4)[4]), (k, FIELD_TOKENS.search(b.split("\n", 4)[4]).group(0))
        for o in c["owns"]:
            for flat in ("agent-runtime", "aux-node", "memory", "tools", "aux-sdk"):
                pre = f"{P}/{flat}/src/"
                if o.startswith(pre) and o.endswith(".test.ts") and "/" in o[len(pre):]:
                    raise AssertionError((k, "nested test never runs", o))
            if "*" in o:
                continue
            if not os.path.exists(os.path.join(REPO, o)) and not o.startswith(D):
                warn.append(f"{k}: new file {o}")
        c["_parsed"] = (len(owns), len(b))
    assert not [w for w in warn if w.startswith("TOO LONG")], [w for w in warn if w.startswith("TOO LONG")]
    # at most 3 factory cards per wave (Cheng 18 Dec); chiefengineer is not a factory job
    for w in {c["wave"] for c in CARDS}:
        n = [c["key"] for c in CARDS if c["wave"] == w and c["who"] in FACTORY]
        assert len(n) <= 3, (w, n, "more than 3 factory cards in one wave")
    # live Ryzen cards one at a time: never two in a wave, each chained to the previous one
    live = sorted([c for c in CARDS if c["live"]], key=lambda c: c["wave"])
    for a, b in zip(live, live[1:]):
        assert a["wave"] < b["wave"] and a["key"] in ancestors(by, b["key"]), (a["key"], b["key"], "live lane not chained")
    # no file owned twice in a wave; shared files chained by after
    for i, a in enumerate(CARDS):
        for b in CARDS[i + 1:]:
            shared = [(x, y) for x in a["owns"] for y in b["owns"] if x != LEARN and y != LEARN and _overlap(x, y)]
            if shared:
                assert a["wave"] != b["wave"], (a["key"], b["key"], "same wave, same file", shared[:2])
                assert a["key"] in ancestors(by, b["key"]) or b["key"] in ancestors(by, a["key"]), (a["key"], b["key"], shared[:2])
    return sorted(set(warn))


def hold_text():
    rows = ["# v1.4.7 held cards: written in scripts/v147_cards.py, NOT created until the condition is met.",
            "# Release one with: python3 scripts/v147_cards.py --create --wave=N --release=<key> (orchestrator, after the condition).",
            "# key | wave | who | condition"]
    rows += [f"{c['key']} | {c['wave']} | {c['who']} | {c['hold']}" for c in CARDS if c["hold"]]
    return "\n".join(rows) + "\n"


def opt(name):
    return [v for a in ARGS if a.startswith(f"--{name}=") for v in a.split("=", 1)[1].split(",") if v]


def main():
    warn = check()
    if "--write-hold" in ARGS:
        os.makedirs(os.path.dirname(HOLD_TXT), exist_ok=True)
        open(HOLD_TXT, "w").write(hold_text())
        print("wrote", HOLD_TXT)
        return
    if os.path.exists(HOLD_TXT):
        assert open(HOLD_TXT).read() == hold_text(), "hold-create.txt is stale: run --write-hold"
    for k in opt("body"):
        sys.stdout.write(body_of(next(c for c in CARDS if c["key"] == k)))
        return
    waves = [int(w) for w in opt("wave")]
    only, release = opt("only"), opt("release")
    if CREATE and len(waves) != 1:
        sys.exit("--create needs exactly one --wave=N (the orchestrator creates one wave at a time)")
    rows = [c for c in CARDS if (not waves or c["wave"] in waves) and (not only or c["key"] in only)]
    if CREATE:
        rc = run_card_mod()
        os.makedirs(os.path.dirname(CARDS_TXT), exist_ok=True)
        for c in rows:
            if c["hold"] and c["key"] not in release:
                print(c["key"], "HELD, not created:", c["hold"])
                continue
            b = body_of(c)
            assert rc.parse_card_fields(b) == (c["owns"], c["accept"]), c["key"]
            p = subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "create", c["title"], "--assignee", c["who"],
                                "--workspace", "dir:" + REPO, "--priority", "10", "--body", b, "--json"],
                               capture_output=True, text=True)
            if p.returncode != 0 or "{" not in p.stdout:
                sys.exit(f"{c['key']}: create failed rc={p.returncode}: {p.stderr or p.stdout}")
            tid = json.loads(p.stdout[p.stdout.index("{"):])["id"]
            s = subprocess.run(SUBSCRIBE + [tid], capture_output=True).returncode
            with open(CARDS_TXT, "a") as f:
                f.write(f"{tid} {c['key']}\n")
            print(c["key"], tid, c["who"], "sub_rc", s, "-> cards.txt")
        return
    if "--md" in ARGS:
        print("| Key | Type | Wave | Pts | Builder | Tier | After | Live | Held | Title |\n|---|---|---|---|---|---|---|---|---|---|")
        for c in rows:
            t = c["title"].replace("v1.4.7 ", "").replace("|", "/")
            print(f"| {c['key']} | {c['kind']} | {c['wave']} | {c['pts']} | {c['who']} | {tier(c)} | {', '.join(c['after']) or '-'} | "
                  f"{'yes' if c['live'] else '-'} | {'HELD' if c['hold'] else '-'} | {t.split(': ', 1)[-1]} |")
        return
    print(f"{'wave':<4} {'key':<6} {'kind':<9} {'who':<13} {'tier':<8} {'pts':>3} {'owns':>4} {'body':>5} {'ttl':>3} {'after':<22} {'hold':<4} title")
    for c in rows:
        print(f"{c['wave']:<4} {c['key']:<6} {c['kind']:<9} {c['who']:<13} {tier(c):<8} {c['pts']:>3} {c['_parsed'][0]:>4} {c['_parsed'][1]:>5} "
              f"{len(c['title']):>3} {','.join(c['after']) or '-':<22} {'HELD' if c['hold'] else '-':<4} {c['title'][7:]}")
    print()
    for w in sorted({c["wave"] for c in rows}):
        ws = [c for c in rows if c["wave"] == w]
        fac = [c["key"] for c in ws if c["who"] in FACTORY]
        print(f"wave {w}: factory {len(fac)} ({', '.join(fac)}), other {', '.join(c['key'] + '/' + c['who'] for c in ws if c['who'] not in FACTORY) or '-'}")
    held = [c["key"] for c in rows if c["hold"]]
    print(f"total: {len(rows)} cards, {sum(c['pts'] for c in rows)} pts, {len({c['wave'] for c in rows})} waves; held {len(held)} ({', '.join(held)}); "
          f"live lane {' -> '.join(c['key'] for c in sorted([c for c in rows if c['live']], key=lambda c: c['wave']))}")
    for w_ in warn:
        print("note:", w_)
    print(f"{len(rows)} cards; every body parsed by fctl run_card (owns, accept, repo); no file owned twice in one wave; shared "
          "files chained by after; at most 3 factory cards per wave; live cards chained one at a time - dry run only, nothing created")


if __name__ == "__main__":
    main()
