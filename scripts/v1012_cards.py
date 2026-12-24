"""Kheira v1.0.12 follow-up cards: what the independent reviews (Chief Engineer + Reach, 7 Dec) found and the orchestrator
re-ran, plus the exploring-flow faults Cheng reported on Ryzen. Cheng 7 Dec: "Send to T3 software-factory for the fixes",
"Review either Chief Engineer and Reach", "Do all the tests on ryzen. The review should check minion codes as well."
Usage: python3 scripts/v1012_cards.py [--create] [--only=key]
"""
import importlib.util, json, os, subprocess, sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CREATE = "--create" in sys.argv
sys_argv0 = list(sys.argv)
spec = importlib.util.spec_from_file_location("v0111", os.path.join(REPO, "scripts/v0111_cards.py"))
sys.argv = ["x"]; m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
S = "aux/packages/mission/static"
P = "aux/packages"
LEARN, UX = ".trail/learnings/**", "docs/ux/v104/**"
COMMON = m.COMMON.replace("docs/v0111-plan.md and ", "").replace("The evidence per item is in the owner's", "The owner's")
# Cheng 6 Dec (rule from day one): "Instead of reinventing the codes. I specifically ask that the harness take reference and codes
# from hermes and pi." Every card carries it; the reviewer checks it.
REUSE = ("\n\nREUSE FIRST (owner rule from day one): before writing new code, look for the same thing in Hermes Agent "
         "(/home/ngom/.hermes/hermes-agent: Python; e.g. tools/skills_hub*.py, skills_sync.py, skill_provenance.py, skills_guard*.py, "
         "skill_manager_tool.py, agent/curator.py, agent/context_compressor.py, tools/delegate_tool.py) and in pi (the @earendil-works/pi-* "
         "packages Kheira already uses, under aux/node_modules/@earendil-works/, and its upstream pi-mono). Port or reuse its design, data "
         "shapes and logic (translated to TypeScript where needed) instead of inventing a new one. Your Trail learning and your result "
         "notes must name what you took from Hermes/pi (file + what), or say plainly that nothing there fits and why. Search three places and name the hits you used or rejected: (1) ls ~/.hermes/hermes-agent/{tools,agent} | grep -i <topic> and grep -rl <word> there; (2) grep -rl <word> aux/node_modules/.pnpm/@earendil-works+pi-*/node_modules/@earendil-works/*/dist; (3) trail ask \"<plain words>\" (Kheira may already have it: never add a second copy of a redaction, scan, schema check or install path). Every commit carries one trailer line per source, e.g. \"Reuse: hermes tools/skills_sync.py _update_existing_skill -> <your file> (<what>)\" or \"Reuse: none - <searched> - <why it does not fit>\"; a new file over ~100 lines starts with a header comment naming its source (Hermes is MIT: keep the attribution). Per-card reuse list: docs/research/2026-12-06-reuse-audit.md section 3.")
COMMON = COMMON + REUSE
F = "/home/ngom/.local/bin/kheira-accept"  # Cheng 5 Dec: card checks run on Ryzen (WSL); falls back to the capped Linux box
MTEST = f"{F} --filter @trellis/mission test && echo accept-ok"
ALL = f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/browser-ext --filter @trellis/pane test && echo accept-ok"
LTEST = f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/browser-ext test && echo accept-ok"
ROW = "Read the owner's words and the cause found so far: grep -n -E '^[|] ({ids}) ' CHANGELOG.md."
BRIDGE = ("A new static/*.test.mjs needs a one-line bridge src/ui/<name>.static.test.ts (the package test glob runs only "
          "src/**/*.test.ts), like src/ui/d66.static.test.ts. Tests that already exist outside your owns and assert old behaviour: "
          "list them in your notes instead of leaving them red.")


EFF = ("Evidence: docs/e2e-effibit01/2026-12-04/report.md and report-run1.md (the detailed test on effibit01, Kheira v1.0.3, "
       "with the Edge add-on paired and God's Eye View attached).")

RR = "/home/ngom/trellis-demo/review-repros-v1012"
LIVE = ("The owner's live evidence: /home/ngom/trellis-demo/overnight-7dec.md (Ryzen and effibit01, v1.0.11) and the reviews with their "
        "repro tests under " + RR + "/<seat>/ (REVIEW.md + the exact test files; copy a repro into your worktree, it must fail before "
        "your fix and pass after).")
CARDS = [
 dict(key="explore", who="t3-claude", pts=8, after=[],
  title="v1.0.12 exploring on Ryzen: pane browser renders WebGL, own pane used, one approval, Stop stops, no empty skills",
  owns=["core/internal/pane/**", f"{P}/mission/src/assist/explore*.ts", f"{P}/mission/src/assist/explore*.test.ts",
        f"{P}/mission/src/learn/**", f"{P}/aux-node/src/wire_learn*.ts", f"{P}/mission/static/learn*.mjs", f"{P}/mission/static/operate.mjs",
        f"{P}/mission/static/minion-operate.mjs", f"{P}/mission/src/ui/**", LEARN],
  accept=f"(cd core && go test ./internal/pane/...) && {F} --filter @trellis/mission --filter @trellis/aux-node test && echo accept-ok",
  steps=["Why: the owner (Cheng) on Ryzen: 'do a code review on the exploring flow, it not working. It keep repeating, asking approval, "
         "nothing get recorded and manually doing it also failed'. Two reviewers (Reach FOUND 7, Chief Engineer FOUND 5) and the orchestrator's "
         "re-run agree. " + LIVE + " Read rx-reach/REVIEW.md and rx-chiefengineer/REVIEW.md first. Find code with Trail: trail ask 'explore session "
         "pane pick', trail ask 'learn api capture start', trail callers openTestPane.",
         "(1) core/internal/pane/pane.go:183-195 launches the pane browser --headless --disable-gpu with no software GL, so God's Eye View's "
         "WebGL (Cesium) map never finishes and ignores clicks on Ryzen while search typing works. Add the software-GL flags Chromium needs "
         "(e.g. --use-angle=swiftshader / --enable-unsafe-swiftshader, check the Chromium build Kheira ships) and a Go test on the argv.",
         "(2) Exploring and 'Record this app's data calls' pick the owner's attached add-on tab over Kheira's own pane, even when the owner says "
         "'in Kheira's own pane (not my attached browser tab)'; the minion page never passes the canvas pane; the OVERLORD Operate page drives an "
         "add-on tab through the LOCAL Watch/Learn routes instead of /browser/learn/watch/start. Prefer Kheira's pane, honour the owner's words, "
         "pass the pane from both pages, use the add-on routes for add-on tabs (repros rx-reach rx_review_b RX-B1, rx-chiefengineer review_t8abcdbbb*).",
         "(3) The approval card is asked BEFORE anything checks the pane/tab can be captured; a dead tab fails after approval silently and every "
         "retry asks a new card. Check first, say plainly in Agent Chat why it cannot start, and never ask a card for a start that cannot work "
         "(repro rx-reach rx_review_a RX-A; rx-chiefengineer aux-node review_t8abcdbbb).",
         "(4) Stop: 'stop' is swallowed while the turn runs and /stop ends only the agent turn; finish/verify/review then still click and a "
         "'finished ... saved' arrives. Stop ends the whole session, no test runs, no saves, one plain 'stopped' line (RX-B2). "
         "(5) The half-time cut-off starts the feature sweep while the agent turn still clicks the same pane: cancel the turn first (RX-B3).",
         "(6) Leftover steps are saved as a skill named after the app ('God's Eye View: God's Eye View') and a replay whose clicks changed nothing "
         "is 'working' when the skill has no goal: do not save goal-less leftovers; a skill with no goal and no page change is not working "
         "(rx-chiefengineer learn/review_t8abcdbbb). (7) R142a second half: openTestPane (wire_learn.ts ~3024) opens the hidden test pane as "
         "agent 'kheira-skill-test', which does not exist, so core refuses it (E_NOT_FOUND) and click skills wait forever: open it on an "
         "existing agent (as explore open() does, 'overlord' / the node default) and keep the test identity in the stamp; the fake ctl.open in "
         "tests must refuse unknown agents (rv-learn-chiefengineer r142_review_hidden.test.ts + core r142_review_test.go).",
         "Tests first, one per item, each failing before the fix. Run the unit tests in a subagent as your brief says."],
  test="each of items 1-7 has a test that fails on main and passes after; the reviewers' repro files pass",
  out="planner and plan card (card plan2); runner Stop/confirm (card run2); skill inputs (card skillin); any live change on Ryzen or effibit01."),
 dict(key="plan2", who="t3-claude", pts=5, after=[],
  title="v1.0.12 planner follow-ups: right skill after a repair, pending approvals kept, short names, plan on mission page",
  owns=[f"{P}/mission/src/plan/**", f"{P}/mission/src/assist/approvals*.ts", f"{P}/mission/src/assist/r147*.ts", f"{P}/mission/src/assist/review*.ts",
        f"{P}/mission/src/kanban/**", f"{P}/mission/static/kanban*.mjs", f"{P}/mission/src/ui/**", LEARN],
  accept=MTEST,
  steps=["Why: the independent review of the merged R143/R144/R147/R148b planner fixes (main cbdc7e75) found real faults; the orchestrator "
         "re-ran each repro and it fails. " + LIVE + " Read rv-plan-reach/REVIEW.md and rv-plan-chiefengineer/REVIEW.md. " + ROW.format(ids="R143|R144|R147|R148"),
         "(a) keepFirstSkills (R143 repair) restores skills by position, so a repair that reorders/rewords steps gets the skills swapped "
         "between steps (repro rv-plan-reach plan/review_keep_skills_repro.test.ts): match a restored skill to the step it belongs to by "
         "meaning (the skill fits the step words), or drop it. (b) With the store full of approved plans, the trim evicts a brand-new PENDING "
         "approval (repro assist/review_trim_repro.test.ts): never drop a pending approval; drop old approved ones first.",
         "(c) Short-name machine matching (R144) pins a mission when an ordinary word in the objective equals a short name ('web' -> trellis-m-web; "
         "CE probe 'short-name match collision'): use a short name only as 'on <name>' / 'machine <name>' or when it has a digit/hyphen; "
         "'Run it on effibit01' still matches. (d) R147 asked for 'the same detail on the mission page's plan': the Mission Plan "
         "(static/kanban.mjs renderCard, src/kanban/project.ts) shows no skill, inputs or done-when; show the same per-step detail there.",
         "Tests first. Run the unit tests in a subagent as your brief says."],
  test="repros (a) (b) fail before and pass after; a 'web' word does not pin; the mission page plan card lists skill + inputs + done-when",
  out="the plan card's machine names right after planning (card run2, aux-node missions.ts); runner; exploring."),
 dict(key="run2", who="t3-claude", pts=5, after=[],
  title="v1.0.12 runner follow-ups: report steps not blocked by page words, chat Stop reaches the run, machine names",
  owns=[f"{P}/mission/src/runner/**", f"{P}/mission/src/chat/**", f"{P}/aux-node/src/missions.ts", f"{P}/aux-node/src/missions*.test.ts",
        f"{P}/aux-node/src/fleet.ts", f"{P}/aux-node/src/fleet*.test.ts", LEARN],
  accept=LTEST,
  steps=["Why: the independent review of the merged R145/R146/R148a runner fixes found real faults; the orchestrator re-ran each repro "
         "and it fails. " + LIVE + " Read rv-run-reach/REVIEW.md and rv-run-chiefengineer/REVIEW.md. " + ROW.format(ids="R145|R146|R148"),
         "(a) Regression of R146b: report-only steps whose words mention a page word ('open questions', 'selected aircraft's flight number', "
         "'visible') are no longer chat-only and block; tell a step that CHANGES the page (switch/select/open/move ... to a state) from one that "
         "only REPORTS (post/say/report ... in the chat) by its verb, not by any page word (repros runner/review_t_f4f692b4.test.ts in both seats). "
         "(b) A report step that asks for data (e.g. the selected aircraft's flight number) is confirmed only when the chat answer contains it "
         "(step 4 was 'confirmed (agent)' naming no aircraft while Live Flights was OFF).",
         "(c) Stop: a bare 'Stop' posted from the mission chat with the default/empty Talk-to (no `to`) steers nothing and stops nothing "
         "(rv-run-reach chat/review_t_f4f692b4.test.ts) - route it to the mission's running task; a Stop to a claimed task still opening its app "
         "is accepted then ignored (rv-run-chiefengineer); a Stop during a skill replay waits for the replay and sends cancelTurn with no turn: "
         "cut the replay. Must work for a minion task AND a main-machine (n-local, selfRunner) task. (d) planAndPost (aux-node missions.ts) "
         "posts the re-plan card without the machines map, so it says 'Machine: n-local': pass names (repro rv-plan-reach "
         "assist/review_machine_words_repro.test.ts shows the formatter side).",
         "Tests first. Run the unit tests in a subagent as your brief says."],
  test="each review repro fails before and passes after, for both a minion task and an n-local task",
  out="planner (card plan2); exploring (card explore); skill inputs (card skillin)."),
 dict(key="stopx", who="t3-claude", pts=2, after=[],
  title="v1.0.12 typing 'stop' in Agent Chat ends a running exploring session (overlord and minion chat)",
  owns=[f"{P}/mission/src/assist/assist.ts", f"{P}/mission/src/assist/assist*.test.ts", f"{P}/mission/src/assist/explore_chat*.ts",
        f"{P}/mission/src/learn/explore_stop*.ts", f"{P}/aux-node/src/wire_ui_minion.ts", f"{P}/aux-node/src/wire_ui_overlord.ts",
        f"{P}/aux-node/src/wire_ui_*.test.ts", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node test && echo accept-ok",
  steps=["Why: Reach's review of the exploring card (merged 0c07af6b) found that typing a bare 'stop' (or 'stop exploring') in Agent Chat "
         "does not end a running exploring session: only /stop (a cancelled turn) and the Watch/Learn Stop button call stopExploring. "
         "learn/explore_stop.ts says a bare 'stop' word ends it, but nothing routes chat text to stopExploring/isExploring. "
         "Cheng stops things by typing 'stop' in the chat.",
         "Where chat text is handled: trail ask 'agent chat message explore stop'; assist.ts (overlord) and the minion chat path "
         "(aux-node wire_ui_minion.ts / wire_ui_overlord.ts). When an exploring session is running for that chat's pane/agent "
         "(isExploring), a bare 'stop' / 'stop it' / 'stop exploring' (same words as runner/run.ts BARE_STOP_RE) calls stopExploring, "
         "cancels the agent turn, and replies one plain line ('Stopped exploring. Kept N skills.' or what the session reports). "
         "Any other message, or 'stop' with no exploring running, goes the ordinary way.",
         "Must work on Ryzen's main machine (overlord + its own n-local minion on one machine) AND a minion's own chat.",
         "Tests first. Run the unit tests in a subagent as your brief says."],
  test="with an exploring session running, a chat 'stop' ends it (isExploring false after), the turn is cancelled and one plain line is posted; "
       "without exploring, 'stop' behaves as before; covered for the overlord chat and a minion chat",
  out="skill inputs (card skillin)."),
 dict(key="planlearn", who="t3-claude", pts=8, after=[],
  title="v1.0.13 R158: the planner learns from each mission what worked and what failed, and uses it for the next plan",
  owns=[f"{P}/mission/src/plan/**", f"{P}/mission/src/runner/**", f"{P}/mission/src/missions/**", f"{P}/mission/src/learn/plan_journal*.ts",
        f"{P}/aux-node/src/missions*.ts", f"{P}/mission/static/mission*.mjs", f"{P}/mission/static/learn*.mjs", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node test && echo accept-ok",
  steps=["Why: the owner (Cheng) 7 Dec, verbatim: \"The planner need to have skill to learn and improve on how he craft what work and what does not as well\" "
         "and \"Add the planner learning into the current build and start building and install\". " + ROW.format(ids="R153|R154|R155|R157|R158"),
         "Live evidence, three Changi runs today on v1.0.12 (read them): docs/e2e-ryzen/2026-12-07/changi-run1-effibit01-chat.json (effibit01: step 1 app command "
         "'Show in gods eye view' with area put the map on Changi in one go; step 3 refused because done-when wanted 'switched ON' but the app showed "
         "'Live Flights: FALLBACK' with a live aircraft count) and changi-run3-chat.json (Ryzen: the planner did NOT reuse that app command, it typed into the "
         "search box; step 3 refused 3 times because done-when said 'a readout names Singapore Changi Airport' and the app never prints the name although the "
         "map sat on the airport's coordinates). Steps after 3 never ran in any run.",
         "Build a planner journal per app, like the self-improving explore skill (D110a, trail ask \"explore skill journal\"): after every mission step ends "
         "(confirmed, refused, stopped, owner Retry/Skip), record the step words, the way used (skill / app command + inputs / agent on page), the done-when text, "
         "the outcome, and when refused what the page actually showed. Keep it as a planner skill on the machine that plans (overlord), per app, with plain lessons: "
         "'for <goal> use <way>, it worked N times', '<way> failed: <why>', 'the app shows <state> as <words> (e.g. Live Flights: FALLBACK + count = on; "
         "position readout 1.35N 103.99E = at Changi; it never prints the airport name)', 'clear the first-run Welcome overlay first'.",
         "Use it when planning (plan/turn.ts prompt and planQuality): put the app's lessons in the planning prompt; prefer ways that worked for the same goal "
         "(e.g. the 'Show in gods eye view' command for putting a place on the map); never word a done-when with words the journal says the app does not show; "
         "word it the way the app shows it. Also in the step check (runner done-when judge): accept a state the journal recorded as the app's way of showing "
         "done (R153).",
         "Owner can see and edit it: the planner skill shows on Watch/Learn's Learned skills (or the mission page) as a plain list of lessons per app with "
         "Delete per lesson; a lesson whose way failed twice in a row after it was learned is dropped automatically.",
         "Works when the planner runs on Ryzen (overlord + its own n-local minion) and for steps that ran on a minion (effibit01): the minion's step outcomes "
         "already reach the overlord mission chat; record from there.",
         "Tests first: (1) a refused step with page evidence becomes a lesson; (2) the next plan for the same app and goal names the way that worked and a "
         "done-when in the app's words; (3) a 'FALLBACK + count' state is accepted as on once learned; (4) delete-all of skills does not delete planner lessons "
         "unless asked; (5) a lesson that failed twice is dropped. Run the unit tests in a subagent as your brief says."],
  test="a mission's refused step with page evidence becomes a planner lesson; the next plan for the same app uses the way that worked and words done-when "
       "the way the app shows it; the step check accepts the learned state",
  out="R153 done-check words, R154 first-run overlay, R155 blocked mission state, R157 offline machine (other helpers, same batch)."),
 dict(key="skillin", who="t3-agy", pts=3, after=["run2", "explore"],
  title="v1.0.12 app-command skills take the mission's inputs, not the test values; step text and origin line right",
  owns=[f"{P}/mission/src/learn/source/**", f"{P}/skills/src/**", f"{P}/mission/src/plan/command_step*.ts", f"{P}/mission/src/learn/replay*.ts", f"{P}/mission/src/learn/skillfile*.ts", f"{P}/mission/src/learn/tool_way*.ts", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/skills test && echo accept-ok",
  steps=["Why: the owner saw skills 'not used properly'. Ryzen's skill file C:\\ProgramData\\Trellis\\auxstate\\skills\\learned-god-s-eye-view-"
         "aircraft-in-area\\SKILL.md (copy: /home/ngom/.hermes/cache/scratch/skillfile/aircraft-in-area-SKILL.md) made by 'use source code' "
         "stores the tool call with the test values fixed (area lat 37.5013 lon -94.9984 radius 1000 km = Kansas), declares no inputs, its "
         "steps text says 'area=[object Object]', and its description says 'Learned by watching the owner' though made_by is source.",
         "Find where a plan step's skill inputs (way_hint {skill, inputs}) reach the tool call when the step runs (trail ask 'run learned skill "
         "tool args', command_step.ts). Declare the command's inputs from the app's tool schema when the skill is saved, and fill them from the "
         "step's inputs at run time (the test values only as defaults). Write the steps text with real values; the description says 'Read from "
         "the app's code' for made_by=source. Test: 'Aircraft in area' run with Changi's area calls the tool with Changi's area.",
         "Tests first. Run the unit tests in a subagent as your brief says."],
  test="a source-made command skill run with step inputs {area: Changi} calls the app tool with Changi's area, not the saved test area",
  out="exploring (card explore); runner Stop (card run2)."),
]


# a static page test (mission/static/*.test.mjs) runs through a bridge file in mission/src/ui/: a card that owns one owns the bridges too
for _c in CARDS:
    if any(o.startswith(f"{P}/mission/static/") and (o.endswith(".test.mjs") or o.endswith("/**")) for o in _c["owns"]) and f"{P}/mission/src/ui/**" not in _c["owns"] and f"{P}/mission/src/**" not in _c["owns"]:
        _c["owns"].insert(len(_c["owns"]) - 1, f"{P}/mission/src/ui/**")

# v1.0.7: tests run on Ryzen via ryzen-test.sh / kheira-accept (allowed); nothing else touches Ryzen or effibit01
TAIL7 = ("Do NOT connect to effibit01. Ryzen: only through /home/ngom/trellis-demo/ryzen-test.sh (tests) unless a step says more; never Kheira's own install there. MINION SIDE: Ryzen runs the overlord AND its own local minion (node n-local, fleet.ts selfRunner); every fix must work on both paths. TESTS ON RYZEN ONLY (owner rule): never run node --test / pnpm test / go test on this Linux box, not in a subagent either; commit, then /home/ngom/trellis-demo/ryzen-test.sh <worktree> <packages> (\"go\" for core).\n"
         "Commit after each step.")


def body(c):
    head = [f"repo: {REPO}", "owns: " + ", ".join(c["owns"]), "accept: " + c["accept"]]
    steps = "\n".join(f"{i}. {s}" for i, s in enumerate(c["steps"], 1))
    after = ("This card starts after: " + ", ".join(c["after"]) + " (merged first; build on main as it is then).\n\n" if c["after"] else "")
    brief = ('Kheira v1.0.12 review follow-up (Cheng 7 Dec: fixes go to the factory; reviewers Chief Engineer and Reach). '
             'Find code with Trail first (trail ask / callers / skeleton). Tests first. Add a Trail learning. No deploy.')
    return ("\n".join(head) + "\n\n" + brief + "\n\n" + c["title"] + "\n\n" + after + COMMON + "\n\nSteps, in order:\n" + steps +
            "\n\nTest to write first: " + c["test"] + "\n\nOut of scope: " + c["out"] + "\n\n" + TAIL7 + "\n")


def check():
    by = {c["key"]: c for c in CARDS}
    assert len(by) == len(CARDS)
    for c in CARDS:
        assert c["who"] in ("t3-claude", "t3-agy"), c["key"]
        assert all(a in by for a in c["after"]), c["key"]
        assert len(c["title"]) <= 118, (c["key"], len(c["title"]))
        assert c["accept"].endswith("&& echo accept-ok"), c["key"]
        assert LEARN in c["owns"], c["key"]
        prose = body(c).split("\n", 3)[3]
        assert not m.FIELD_TOKENS.search(prose), (c["key"], m.FIELD_TOKENS.search(prose).group(0))
    assert {c["who"] for c in CARDS} <= {"t3-claude", "t3-agy"}


def main():
    rc = m.run_card_mod()
    check()
    ids = {}
    only = [a.split('=',1)[1] for a in sys_argv0 if a.startswith('--only=')]
    for c in CARDS:
        if only and c['key'] not in only: continue
        b = body(c); o, a = rc.parse_card_fields(b)
        assert o == c["owns"] and a == c["accept"], (c["key"], o[:3], a[:60])
        assert rc.resolve_repo(b, "/x") == REPO, c["key"]
        if not CREATE:
            print(f"{c['key']:<7} {c['who']:<9} {c['pts']}pt {len(o):>2} owns after {c['after']} | {c['title']}"); continue
        cmd = ["hermes", "kanban", "--board", "trellis-harness", "create", c["title"][:118], "--assignee", c["who"],
               "--workspace", "dir:" + REPO, "--body", b, "--json"]
        if c["after"]:
            cmd[-1:-1] = ["--initial-status", "blocked"]
        p = subprocess.run(cmd, capture_output=True, text=True)
        tid = json.loads(p.stdout[p.stdout.index("{"):])["id"]; ids[c["key"]] = tid
        if c["after"]:
            subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "comment", tid,
                            "Blocked: waits for the v1.0.12 card(s) " + ", ".join(f"{k} ({ids.get(k, '?')})" for k in c["after"]) +
                            " to merge first (they edit the same files). Unblock after their merge."], capture_output=True)
        s = subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "notify-subscribe", "--platform", "telegram",
                            "--chat-id=" + os.environ["KHEIRA_TG_CHAT"], "--thread-id", "27249", "--user-id", os.environ["KHEIRA_TG_USER"], "--chat-type", "group",
                            "--delivery-mode", "notify+wake", tid], capture_output=True).returncode
        print(c["key"], tid, c["who"], "blocked" if c["after"] else "ready", "sub", s)
    if not CREATE:
        print(f"{len(CARDS)} cards; every body parsed (owns, accept, repo) - dry run only, nothing created")


if __name__ == "__main__":
    main()
