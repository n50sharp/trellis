#!/usr/bin/env python3
"""DRAFT, DRY-RUN BY DEFAULT: v0.11.1 fix-batch factory cards (Cheng 30 Nov: "Start v0.11.1") for board trellis-harness.
Items: D42-D51, R78, R79, R80 (CHANGELOG rows marked "asked (v0.11.1)"). Not here: R76, R77, R81 (v0.11.2).
Evidence per item: docs/v0111-plan.md.
Usage: v0111_cards.py --dry                       print key, title, after, owns count, body length + fctl parser check
       v0111_cards.py --show <key>                print one card body
       v0111_cards.py --create --topic 27249 [--only k1,k2]
                                                  create the cards (cards with an `after` list are created blocked,
                                                  with a comment naming what they wait for) and notify-subscribe each.
check() runs before every mode: fctl's own run_card.parse_card_fields / resolve_repo over every body, the three header
lines, no stray field tokens in the prose, accept ends with '&& echo accept-ok', every --filter names a real workspace
package (pnpm -r ls), `after` keys exist and form no cycle.
"""
import os, json, re, subprocess, sys

BOARD = "trellis-harness"
REPO = "/home/ngom/fleet-workspaces/trellis-harness/trellis"
WHO = "t3-claude"
CHAT_ID = os.environ["KHEIRA_TG_CHAT"]
USER_ID = os.environ["KHEIRA_TG_USER"]
ARGS = sys.argv[1:]

M = "aux/packages/mission"
AN = "aux/packages/aux-node"
AR = "aux/packages/agent-runtime"
PN = "aux/packages/pane"
BX = "aux/packages/browser-ext"
LEARN = ".trail/learnings/**"

TAGS = '-tags "$(bash ../scripts/go-tags.sh)"'


def AUX(pkgs):
    return ("cd aux && pnpm install --frozen-lockfile && pnpm --workspace-concurrency=1 --fail-if-no-match " +
            " ".join(f"--filter {p}" for p in pkgs) + " test && echo accept-ok")


def GO_BROKER():
    """Core prefix copied from scripts/ci.sh (gofmt, vet linux + windows, test) for one package, plus core_size."""
    return ("cd core && gofmt -l . | (! grep .) && go vet " + TAGS + " ./internal/broker/ && GOOS=windows go vet " +
            TAGS + " ./internal/broker/ && go test -count=1 " + TAGS + " ./internal/broker/ && cd .. && "
            "bash scripts/core_size.sh && ")


BRIEF = ('Approved Trellis beta batch v0.11.1 (Cheng 30 Nov: "Start v0.11.1"). Find code with Trail first '
         '(trail ask / callers / skeleton). Tests first. Add a Trail learning. No deploy.')

COMMON = (
    "Everything you need is in this card body (builders cannot read kanban comments). The evidence per item is in "
    "docs/v0111-plan.md and the owner's own words are in the CHANGELOG.md rows named in the title (read those rows "
    "first: grep -n '^| <id> ' CHANGELOG.md). Never edit a package.json, pnpm-lock.yaml, core/go.mod or core/go.sum and "
    "add no dependency. Test globs: @trellis/mission runs only src/**/*.test.ts, so for every new static/*.test.mjs add a "
    "one-line bridge file src/<area>/<name>.static.test.ts that imports it (pattern: src/ui/operate.static.test.ts); "
    "@trellis/aux-node and @trellis/agent-runtime run only src/*.test.ts (flat), so put their new tests directly in src/. "
    "Plain words in every text the owner sees. Write the Trail learning with `trail note --title ... -m ...` (decided / "
    "ruled out / watch out, naming the code) and stage .trail/learnings in the same commit."
)

TAIL = ("Do NOT connect to effibit01 or ryzen (no ssh, no scheduled tasks, no remote runs) - tests on this machine only.\n"
        "Commit after each step.")

CARDS = [
    # ------------------------------------------------------------------ no dependencies
    dict(
        key="runner",
        title="D48 + D49 (v0.11.1): owner's steps run as one ordered task per machine, one pane per app reused, "
              "panes close when the mission ends",
        after=[],
        owns=[f"{M}/src/runner/**", f"{M}/src/plan/**", f"{M}/src/assist/assist.ts",
              f"{M}/src/assist/handoff_v0111.test.ts", f"{AN}/src/missions.ts", f"{AN}/src/wire_trust_overlord.ts",
              f"{AN}/src/wire_trust_minion.ts", f"{AN}/src/wire_services.ts", f"{AN}/src/mission_end_panes.test.ts",
              LEARN],
        pkgs=["@trellis/mission", "@trellis/aux-node"],
        steps=[
            "Reproduce testrun 6 in a test first. Use a mission with 5 numbered owner steps for one machine, step 5 being "
            "a clean-up step, and run it both ways: through the overlord helper's hand-off "
            "(mission/src/assist/assist.ts handoffPrompt ~L472-481 hands one step at a time with take_work, and "
            "mission/src/plan/work.ts takeWork makes one E31 task per call) and through the planned start "
            "(mission/src/plan/fanout.ts ~L102-130 makes one task per step). Write down which path makes 5 tasks and "
            "how clean-up could arrive 2nd. The minion runs one task per agent in arrival order "
            "(fleet/src/minion/intake.ts L10-11).",
            "Make each machine's steps ONE ordered task: one task body with the owner's steps in the owner's order "
            "(workTaskBody already carries `steps`, and runner/run.ts turnTextFor shows them), clean-up last. Change "
            "the hand-off prompt so the helper hands all of a machine's steps in one take_work. Change fanout so the "
            "rows of one machine become one task, with the step -> task links all pointing at it. A capability step "
            "and the R68 clean-up-on-every-machine rule keep working.",
            "Ask for ONE Apprentice approval per mission run on a machine. runner/run.ts #askOwner (~L204-206, L254) "
            "asks for every task now. An approval given for a mission covers later tasks of the same mission on that "
            "machine until the mission ends or its mode changes. A Deny still blocks.",
            "Open ONE pane per app per machine per mission, and reuse it in every step. runner/run.ts ~L222-236 calls "
            "host.open per task, and chat-work tasks (~L208-210) let the agent open a fresh pane each time. Reuse an "
            "open pane of the same mission + app (web origin or desktop command) on this machine, in the runner hook "
            "and in the agent's pane_open path (aux-node/src/wire_services.ts AppHost). An owner-opened pane or an "
            "attached extension tab is never taken over.",
            "Close a mission's panes when the mission ends (done, failed, archived). When aux-node/src/missions.ts "
            "sees the end state, push to every machine that ran its tasks. Reuse the O2M mission.mode push "
            "(wire_trust_overlord.ts ~L160-163, received in wire_trust_minion.ts) with an `ended` flag; do NOT add a "
            "new core fleet kind. The minion closes them with AppHost.closeMission (wire_services.ts ~L92). On "
            "overlord start, send the same push for ended missions so leftover panes from earlier missions close too.",
        ],
        test=("mission/src/runner/run.test.ts and plan/plan.test.ts cases: 5 steps -> 1 task per machine, steps in order, "
              "clean-up last; one approval for two tasks of one mission; the second task reuses the first pane "
              "(host.open called once); handoff_v0111.test.ts for the hand-off prompt. "
              "aux-node/src/mission_end_panes.test.ts: a mission going done pushes `ended`, and the minion side calls "
              "closeMission for that mission only."),
        out="Goal judgement and auto-done (card judge), the chat look (card opui), pane list labels and duplicates "
            "(card panes), approval timeouts (card aptime).",
    ),
    dict(
        key="aptime",
        title="D42 (v0.11.1): approval wait aligned to 15 min, minion Stop closes approvals, late overlord approval "
              "accepted",
        after=[],
        owns=[f"{AR}/src/pane-host.ts", f"{AR}/src/pane_host_d42.test.ts", f"{PN}/src/controller/act.ts",
              f"{PN}/src/controller/act.test.ts", f"{AN}/src/minion_pages.ts", f"{AN}/src/agent_control.ts",
              f"{AN}/src/agent_control.test.ts", f"{AN}/src/d42_stop.test.ts", f"{M}/src/assist/approvals.ts",
              f"{M}/src/assist/approvals_d42.test.ts", "core/internal/broker/appact.go",
              "core/internal/broker/appact_test.go", LEARN],
        pkgs=["@trellis/agent-runtime", "@trellis/pane", "@trellis/aux-node", "@trellis/mission"],
        go=True,
        steps=[
            "Align the two waits. agent-runtime/src/pane-host.ts L31 gives pane.act 185 s, but the machine holds an "
            "action for the owner's OK for up to APPROVAL_HOLD_MS = 15 min (pane/src/controller/act.ts L40). Make "
            "the agent side wait at least the hold plus a margin, taken from the one constant (no second copy of 15 "
            "min).",
            "Make the minion's own Stop close open approvals. aux-node/src/minion_pages.ts L370-376 hooks "
            "POST /ops/stop, but nothing on the minion server answers it (see the KNOWN LIMIT comment). Answer it "
            "there: call AgentControl.stopAll (aux-node/src/agent_control.ts L60), which also wakes "
            "stopAllApprovals, then remove the KNOWN LIMIT note. A waiting pane action must end with the owner's "
            "Stop, not with a timeout.",
            "Accept a late approval from the overlord page. The core keeps an app.act request open for 120 s "
            "(core/internal/broker/appact.go L18 appActTTL; act.ts L35 APPROVAL_WAIT_MS), but the machine holds it "
            "for 15 min, so an Approve after 120 s is refused (HELD_NOTE, act.ts L42). Raise appActTTL to the same "
            "15 min and make APPROVAL_WAIT_MS follow it. Check that broker/service.go MaxWait (L28) is not what "
            "bounds app.act. Then drop HELD_NOTE, or keep it only for a request that is really past 15 min. If "
            "raising the core TTL turns out wrong, stop and say why in the card result; do not build a relay instead.",
        ],
        test=("core/internal/broker/appact_test.go: a decision at 14 min is accepted, at 16 min it is expired. "
              "pane/src/controller/act.test.ts: the wait constants line up. agent-runtime/src/pane_host_d42.test.ts: "
              "the act timeout is at least the hold. aux-node/src/d42_stop.test.ts: POST /ops/stop on the minion "
              "server answers 2xx, closes a pending chat approval, and wakes a waiting action with a Deny."),
        out="How approvals look in Agent Chat (card apchat). The overlord's own Stop route (unchanged).",
    ),
    dict(
        key="fixes",
        title="D44 + D46 + D48 (v0.11.1): clean minion replies, UIA token file the user can read, hash-only navigate "
              "does not wait 15 s",
        after=[],
        owns=[f"{AR}/src/reply_clean.ts", f"{AR}/src/reply_clean.test.ts", f"{AR}/src/loop.ts",
              f"{AN}/src/minion_chat.ts", f"{AN}/src/wire_ui_minion.ts", f"{AN}/src/d44_minion_reply.test.ts",
              f"{PN}/src/desktop/node.ts", f"{PN}/src/desktop/node.test.ts", f"{PN}/src/desktop/live-check.ts",
              f"{PN}/src/driver/actions.ts", f"{PN}/src/driver/navigate_hash.test.ts", LEARN],
        pkgs=["@trellis/agent-runtime", "@trellis/pane", "@trellis/aux-node"],
        steps=[
            "D44: reproduce the garbled answer. Feed a model reply with leaked tool-call markup (DeepSeek-style "
            "<\uff5ctool\u2581calls\u2581begin\uff5c> ... markers, <tool_call>...</tool_call>, and 'OK' repeated with stray "
            "text) through both minion outlets: aux-node/src/wire_ui_minion.ts createMinionChat (~L231-235, out.text "
            "into Agent Chat) and aux-node/src/minion_chat.ts L31-32 (fleet agent_turn). Find out whether "
            "agent-runtime passes the raw text through (loop.ts finalizeTurn ~L2040, text join ~L1696).",
            "D44: add one cleaner, agent-runtime/src/reply_clean.ts, that removes tool-call markup and leaked control "
            "tokens and folds an immediately repeated answer. Use it where the final text is made, or at both "
            "outlets. A clean answer 'OK' stays exactly 'OK'.",
            "D46: pane/src/desktop/node.ts L117-121 writes the one-use UIA token to os.tmpdir() (C:\\Windows\\Temp for "
            "a SYSTEM aux), which the signed-in user cannot read. Write it to a folder the named user can read, the "
            "same place the live workaround uses (a uiatmp folder under the Trellis ProgramData/state dir), and "
            "grant that user read access through the existing exec seam. Linux and the plain user-level aux keep "
            "today's behaviour. Make the same change in live-check.ts L78.",
            "D46: node.ts L126-130 swallows a failed helper start. Log it once with the reason (onError or the "
            "node's log), without the token.",
            "D48 navigate: pane/src/driver/actions.ts ~L1135-1150 always waits for Page.loadEventFired. A hash-only "
            "(same-document) navigation never fires it, so the action times out after 15 s. When Page.navigate "
            "answers without a loaderId (same document), do not wait for the load event.",
        ],
        test=("agent-runtime/src/reply_clean.test.ts (markup removed, 'OK' kept, normal text untouched); "
              "aux-node/src/d44_minion_reply.test.ts (both outlets show the clean text); pane/src/desktop/node.test.ts "
              "(task mode with a named user: token path is not os.tmpdir(), the access command names the user, a "
              "failed start is logged); pane/src/driver/navigate_hash.test.ts (fake CDP: a hash-only navigate "
              "returns at once, a full navigate still waits)."),
        out="Live checks on Windows (the orchestrator runs them after merge). Chat look on the overlord.",
    ),
    dict(
        key="extlearn",
        title="R79 (v0.11.1): Watch me and Learn API from the browser extension's attached tab",
        after=[],
        owns=[f"{BX}/src/**", f"{BX}/test/**", f"{BX}/static/sidepanel.html", f"{BX}/static/sidepanel.css",
              f"{M}/src/browserext/**", f"{M}/src/learn/**", f"{AN}/src/wire_learn.ts", f"{AN}/src/r79_ext_learn.test.ts",
              LEARN],
        pkgs=["@trellis/browser-ext", "@trellis/mission", "@trellis/aux-node"],
        steps=[
            "Read how the two features work today. Learn API takes captures through ApiLearnPorts.openCapture "
            "(mission/src/learn/apilearn.ts L84; pane side pane/src/driver/netcapture.ts), and Watch me gets owner "
            "input through Recorder.feed (learn/recorder.ts L98). The extension drives opted-in tabs over "
            "chrome.debugger (browser-ext/src/debugger_driver.ts) and talks to aux through browser-ext/src/protocol.ts "
            "and mission/src/browserext/ws.ts.",
            "Learn API on an attached tab: add an extension message pair to start and stop Network capture on that "
            "tab (CDP Network.* through debugger_driver.ts). Send each call back in the same ApiCall shape. Add an "
            "openCapture implementation for browser_ext panes in aux (wire_learn.ts ports), so the same "
            "ApiLearnService session, 10-min cap, masking (learn/redact.ts) and learn_api_* audit rows apply.",
            "Watch me on an attached tab: inject a page listener over CDP (Runtime.addBinding + a small script added "
            "with Page.addScriptToEvaluateOnNewDocument and run once on the current page). It records the owner's "
            "clicks, typing and selects with the element's role/name/box, never password-field values. Feed them "
            "into the same recorder session and save the result as the same named app skill.",
            "Side panel: Start/Stop for both on the attached tab, with the same Apprentice approval (the run "
            "approvals path, so it also shows on the machine's page), a running timer and the cap. Detaching the "
            "tab stops a running session.",
        ],
        test=("browser-ext/test/learn_ext.test.ts (fake chrome.debugger: Network events become ApiCall messages, "
              "password values are masked, the listener events reach the recorder messages, Stop/detach ends it); "
              "mission/src/learn/ext_learn.test.ts (a browser_ext session uses the same cap, masking and audit "
              "kinds); aux-node/src/r79_ext_learn.test.ts (wire_learn picks the extension capture for a browser_ext "
              "pane)."),
        out="Approval look in Agent Chat (card apchat). trust/run_approvals.ts (use it as it is). Learn API review "
            "card look (card sizes).",
    ),
    # ------------------------------------------------------------------ chained
    dict(
        key="judge",
        title="D45 + D48 (v0.11.1): missions with all goals met or no goals finish by themselves; owner confirm in "
              "the audit",
        after=["runner"],
        owns=[f"{M}/src/judge/**", f"{M}/src/trust/audit.ts", f"{M}/src/trust/audit_v0111.test.ts",
              f"{M}/static/audit-tab.mjs", f"{M}/static/audit-tab.test.mjs", f"{AN}/src/missions.ts",
              f"{AN}/src/judge_auto.test.ts", LEARN],
        pkgs=["@trellis/mission", "@trellis/aux-node"],
        steps=[
            "No success goals means done. mission/src/judge/turn.ts judgeMission (L153) runs a model turn even with "
            "0 criteria and then waits for Confirm. With no criteria, record a short judgement and end the mission "
            "done by itself: no model turn, no Confirm.",
            "All criteria met means done. After a parsed judgement (turn.ts ~L176-187), when every row is met, end "
            "the mission done by itself (actor overlord, note 'all goals met'). It still waits for the owner only "
            "when a row is unmet or unclear. GoalJudge.open (confirm.ts ~L111) requires a human actor, so add a "
            "separate internal end path; owner Confirm/Override stay as they are. Update the header comment "
            "(confirm.ts L9-12) to the new rule (Cheng 30 Nov).",
            "outcomeOf (confirm.ts L96-97) gives failed for 0 rows, which is how Testrun 5 ended FAILED. 0 rows "
            "means done.",
            "Add GET /mission/api/<id>/judgement in handleJudgeHttp (confirm.ts ~L193-219). It answers "
            "{judgement_id, rows (criterion, text, verdict), outcome, state, waiting_for_owner}, or 404 when there "
            "is none. Card opui builds the goal check on it.",
            "Audit: mission/src/trust/audit.ts L42-50 CATEGORY_KINDS lists no goal kinds. Add mission_goal_judgement "
            "and mission_goal_confirmed under orders, and mission_goal_overridden under overrides. Show them in "
            "static/audit-tab.mjs as plain rows: 'Owner confirmed the goals' / 'Goals met - finished by itself', "
            "with who and when.",
            "Stuck missions: when the overlord starts (aux-node/src/missions.ts, where runJudge is wired ~L645-660 "
            "and ~L718), a mission sitting in judging whose latest judgement is all met or has 0 rows ends done.",
        ],
        test=("mission/src/judge/judge.test.ts cases: 0 criteria -> done with no turn; all met -> done with no "
              "Confirm; one unmet -> stays judging; confirm with 0 rows -> done; GET judgement shape. "
              "audit_v0111.test.ts: confirm and override rows appear. aux-node/src/judge_auto.test.ts: a stuck "
              "all-met mission ends done on start."),
        out="Operation page UI (card opui). The model judging prompt.",
    ),
    dict(
        key="opui",
        title="R78 + D45 + D48 (v0.11.1): goal check with Complete beside the mission on the Operation page; plain "
              "request/answer in Agent Chat",
        after=["judge"],
        owns=[f"{M}/static/operate.mjs", f"{M}/static/operate.html", f"{M}/static/operate.css",
              f"{M}/static/start-bar.css", f"{M}/static/operate.test.mjs", f"{M}/static/goal-check.mjs",
              f"{M}/static/goal-check.css", f"{M}/static/goal-check.test.mjs", f"{M}/src/ui/goal-check.static.test.ts",
              f"{M}/static/chat.mjs", f"{M}/static/assist-panel.mjs", f"{M}/static/assist-panel.test.mjs",
              f"{M}/src/chat/project.ts", f"{M}/src/chat/plain_v0111.test.ts", LEARN],
        pkgs=["@trellis/mission"],
        steps=[
            "Fix the Start bar text. operate.mjs startAvailability L224-225 says 'The result is being checked. It "
            "finishes by itself.' even while the mission waits for the owner. Use GET /mission/api/<id>/judgement "
            "(added by card judge). When it waits for the owner, say 'Waiting for you: check the goals and press "
            "Complete.'; keep 'Checking result...' only while the judge turn runs.",
            "Add the goal check right beside the mission picker (operate.html L33-34), in a new static/goal-check.mjs: "
            "the success goals with met / not met, a Complete button (POST /mission/api/<id>/confirm) and Override "
            "with a note (POST /override {verdict, note}). The 'Checking result' pill on the Start bar opens it. Do "
            "not put a second Complete button anywhere else (Cheng 30 Nov).",
            "After Complete or Override, re-read the mission and the judgement at once and show Done without a "
            "reload. Today the mission is re-read only every 4 s (operate.mjs L1031-1032).",
            "Pin an open judgement at the top of the chat while the mission waits for the owner. chat.mjs "
            "messageActions L118 and assist-panel.mjs show it as message ~45 of 51 today.",
            "Show plain request/answer pairs in Agent Chat. mission/src/chat/project.ts L209-221 turns task_assigned "
            "into a long 'instruction' row and task_progress/task_result into 'report' rows with raw step traces. "
            "Show the request as one short line ('Asked <machine>: <the owner's step words>') and the result as the "
            "plain answer as soon as it arrives (runner answerOf). Keep step traces and pane-fenced text out of "
            "Agent Chat; they stay in Terminal / Steps.",
        ],
        test=("static/goal-check.test.mjs (+ bridge src/ui/goal-check.static.test.ts): goals listed, Complete posts "
              "confirm and the page shows Done without a reload, Override sends the note. operate.test.mjs: Start "
              "bar text when waiting for the owner. src/chat/plain_v0111.test.ts: a task_assigned + task_result pair "
              "projects to one short request and one plain answer, with no trace rows."),
        out="Judge server logic (card judge). Approval messages (card apchat). Polling (card poll). The old page "
            "static/index.html stays as it is.",
    ),
    dict(
        key="apchat",
        title="R80 (v0.11.1): approvals arrive as Agent Chat messages with Approve/Deny inside, no overlay",
        after=["opui", "aptime", "fixes"],
        owns=[f"{M}/static/assist-panel.mjs", f"{M}/static/assist-panel.test.mjs", f"{M}/static/assist-panel.css",
              f"{M}/static/minion-operate.html", f"{M}/static/minion-operate.mjs", f"{M}/static/minion-operate.test.mjs",
              f"{M}/static/operate.mjs", f"{M}/static/operate.test.mjs", f"{M}/static/terminal.mjs",
              f"{M}/static/terminal.test.mjs", f"{M}/src/assist/approvals.ts", f"{M}/src/assist/approvals_r80.test.ts",
              f"{M}/src/trust/run_approvals.ts", f"{M}/src/minionui/ui.ts", f"{M}/src/minionui/r80.test.ts",
              f"{AN}/src/wire_ui_minion.ts", f"{AN}/src/r80_chat_approvals.test.ts", LEARN],
        pkgs=["@trellis/mission", "@trellis/aux-node"],
        steps=[
            "Put every approval into the Agent Chat history. Apprentice run approvals (mission/src/trust/"
            "run_approvals.ts, route minionui/ui.ts L375-380), the Learn API approval (it uses the same path, "
            "aux-node/src/wire_learn.ts L299) and terminal command approvals each become an approval message: kind "
            "(run / learn_api / terminal / pane), a short 'what will happen' line, state, decided_by, decided_at, "
            "expires_at. Use the msg.approval shape assist-panel already reads.",
            "Minion page: remove the separate panel (minion-operate.html L86 #run-approvals, and its code in "
            "minion-operate.mjs L238-239, L363-380). Approve / Deny show inside the chat message "
            "(assist-panel.mjs L315-330 already does this for pane approvals), like Telegram's inline buttons.",
            "After a click, the message shows the choice and who/when. A late or expired request says so in the "
            "same message (no separate line, no 'Timed out' row).",
            "Overlord page, same look: terminal command approvals (terminal.mjs L273-276) and Apprentice approvals "
            "show in Agent Chat with inline buttons. The Approvals tab may stay as a list, but nothing sits over "
            "the page.",
        ],
        test=("src/assist/approvals_r80.test.ts and src/minionui/r80.test.ts: a run approval and a Learn API "
              "approval appear in the chat history and are decided from it; assist-panel.test.mjs: buttons inside "
              "the message, the decided text shows who/when, the expired text; minion-operate.test.mjs: no "
              "#run-approvals panel; aux-node/src/r80_chat_approvals.test.ts: the minion chat route returns them."),
        out="Approval timing (card aptime, merged first). Pane lists (card panes). Dialog sizes (card sizes).",
    ),
    dict(
        key="panes",
        title="D49 (v0.11.1): pane lists without duplicates, labels that tell panes apart, close a stale pane from "
              "the picker",
        after=["apchat"],
        owns=[f"{AN}/src/minion_pages.ts", f"{AN}/src/wire_ui_overlord.ts", f"{AN}/src/d49_panes.test.ts",
              f"{M}/src/canvasstate/**", f"{M}/static/minion-operate.mjs", f"{M}/static/minion-operate.test.mjs",
              f"{M}/static/operate.mjs", f"{M}/static/operate.test.mjs", f"{M}/static/pane-label.mjs",
              f"{M}/static/pane-label.test.mjs", LEARN],
        pkgs=["@trellis/mission", "@trellis/aux-node"],
        steps=[
            "Remove duplicates by pane_id, keeping the browser_ext entry. aux-node/src/minion_pages.ts L270-274 "
            "(GET /mission/api/minion/panes returns [...extPanes, ...localPanes]) and L319-333 (/api/panes) list an "
            "attached tab twice, because the panes host also holds it. Do the same on the overlord side: "
            "wire_ui_overlord.ts L571 livePanes -> mission/src/canvasstate/state.ts L89-93 and "
            "canvasstate/minion_panes.ts listMinionPanes L57.",
            "Make labels tell panes apart. Use one label function (new static/pane-label.mjs) on both pages: "
            "minion-operate.mjs L47-49 and the overlord picker in operate.mjs. Show a short title, then who opened it "
            "(mission name / you / extension), then the time it opened. No long URL. 'by mission' only when a "
            "mission really opened it.",
            "Let the owner close a stale pane from the picker: a close control on rows opened by a mission that is "
            "no longer running. Use the existing close-app route (open-app.mjs postCloseApp). Owner-opened panes "
            "and attached extension tabs are never closed from here.",
        ],
        test=("aux-node/src/d49_panes.test.ts: an attached tab held by both lists comes back once, as browser_ext, "
              "from both routes; src/canvasstate tests for the overlord list; static/pane-label.test.mjs (+ a bridge "
              "under src/canvasstate/): two console panes of different missions get different labels."),
        out="One pane per app and closing on mission end (card runner). Polling (card poll).",
    ),
    dict(
        key="sizes",
        title="D47 + D43 (v0.11.1): Restart dialog sized like the other dialogs; Learn API review card taller with "
              "Save visible and readable text",
        after=["apchat"],
        owns=[f"{M}/static/operate.css", f"{M}/static/minion-operate.css", f"{M}/static/operate.html",
              f"{M}/static/minion-operate.html", f"{M}/static/restart.mjs", f"{M}/static/restart.test.mjs",
              f"{M}/static/learn.mjs", f"{M}/static/learn.css", f"{M}/static/learn.test.mjs",
              f"{M}/static/dialog-size.test.mjs", f"{M}/src/ui/dialog-size.static.test.ts", "docs/ux/v0111/**", LEARN],
        pkgs=["@trellis/mission"],
        steps=[
            "D47: the Restart dialog is operate.html L273-290 and minion-operate.html L151-155. The pages style it "
            "differently (minion-operate.css L467-494 .dialog vs operate.css L807-838; other dialogs use "
            ".browser-dialog max-width 34rem, operate.css L930). Size it like the other Trellis dialogs: contents "
            "fit with no clipping and no inner scroll, and the machine pull-down and buttons are fully visible. Use "
            "the same classes on both pages.",
            "D43: the Learn API review card (learn.mjs reviewCard L139, Save button L383) scrolls inside "
            "max-height min(360px, 65vh) (learn.css L73-74). Make it taller and keep Save always visible (a sticky "
            "footer). Raise the faint text (learn.css var(--muted) at L94, 107, 178, 211, 317, 368 and "
            "opacity 0.62 at L268: step details, Takes line, Terminal, footer) to at least 4.5:1 contrast on the "
            "dark background.",
            "Check both in a real browser on this machine at 1440 px (a local static page with fixture data), and "
            "save before/after screenshots to docs/ux/v0111/. Reference screenshot: /home/ngom/fleet-workspaces/"
            "trellis-harness/docs/ux/v0115/build/r75-9-overlord-review-card-1440.png.",
        ],
        test=("static/dialog-size.test.mjs (+ bridge src/ui/dialog-size.static.test.ts): both pages give the restart "
              "dialog the same dialog class and the machine select + buttons sit inside it; learn.test.mjs: Save "
              "sits outside the scrolling list; a contrast check of the new text colour against the card background "
              "(>= 4.5)."),
        out="Restart reconnect/reload behaviour (card poll). Learn API capture (card extlearn).",
    ),
    dict(
        key="poll",
        title="D50 + D51 (v0.11.1): one shared page feed, quiet hidden tabs, 'slow to answer' note, no reload loop",
        after=["panes", "sizes"],
        owns=[f"{M}/static/live-feed.mjs", f"{M}/static/live-feed.test.mjs", f"{M}/src/ui/live-feed.static.test.ts",
              f"{M}/src/ui/shared-es.static.test.ts", f"{M}/static/shared-es.mjs", f"{M}/static/shared-es.test.mjs",
              f"{M}/static/operate.mjs", f"{M}/static/operate.test.mjs", f"{M}/static/minion-operate.mjs",
              f"{M}/static/minion-operate.test.mjs", f"{M}/static/assist-panel.mjs", f"{M}/static/assist-panel.test.mjs",
              f"{M}/static/tabs-machines.mjs", f"{M}/static/machines.test.mjs", f"{M}/static/mode.mjs",
              f"{M}/static/mode.test.mjs", f"{M}/static/learn.mjs", f"{M}/static/learn.test.mjs",
              f"{M}/static/canvas-view.mjs", f"{M}/static/canvas-view.test.mjs", f"{M}/static/restart.mjs",
              f"{M}/static/restart.test.mjs", f"{M}/static/loading.mjs", f"{M}/static/loading.test.mjs",
              f"{M}/src/ui/loading.static.test.ts", LEARN],
        pkgs=["@trellis/mission"],
        steps=[
            "Measure first, in a test. Mount the Operation page with fake timers and a counting fetch, and count "
            "requests per URL in 16 s. Live on 30 Nov one tab made 172 requests in 16 s: machines x11, mode x10, "
            "and chat / learn status / assist talk / canvas-state x8 each. Today's timers: operate.mjs L572, L630, "
            "L1032, L1167; minion-operate.mjs L609, L765; tabs-machines.mjs L11 (2 s) and L238; learn.mjs L67; "
            "assist-panel.mjs L487, L673.",
            "Use one shared feed per page (new static/live-feed.mjs). One timer, or the /mission/api/stream SSE "
            "already shared by shared-es.mjs, fetches each of those URLs at most once per tick and hands the result "
            "to every panel that wants it. The panels drop their own intervals. Target: an idle tab makes at most "
            "about 20 requests in 16 s.",
            "When the tab is hidden, stop or slow right down (today only canvas shots react, operate.mjs L589). "
            "Refresh at once when it becomes visible.",
            "When the server is slow: never send a second request to a URL while one is still waiting, back off "
            "after slow or failed answers, and show a small 'Connecting... / Trellis is slow to answer' note "
            "(loading.mjs) instead of an endless spinner.",
            "Rule out a reload loop. The only reloads are after a Restart reconnect (operate.mjs L1919-1923, "
            "minion-operate.mjs L730-734, restart.mjs L226 waitForReconnect). Prove in a test that one Restart "
            "click reloads at most once even when the health poll flaps, and that a freshly opened page never "
            "reloads by itself.",
        ],
        test=("static/live-feed.test.mjs (+ bridge src/ui/live-feed.static.test.ts): request count per 16 s, idle "
              "and with a hidden tab, and no overlapping requests per URL; restart.test.mjs: at most one reload per "
              "Restart; loading.test.mjs (+ bridge src/ui/loading.static.test.ts; it has none today): the slow note. "
              "Add the missing bridge for shared-es.test.mjs too."),
        out="Server-side changes to the stream. The live check on ryzen (the orchestrator does it after merge; D50 "
            "and D51 were not reproduced from the Linux box).",
    ),
]

FIELD_TOKENS = re.compile(r"\b(?:accept|owns|budget|harness|spec|repo|base):")


def accept_of(c):
    return (GO_BROKER() if c.get("go") else "") + AUX(c["pkgs"])


def body_of(c):
    head = [f"repo: {REPO}", "owns: " + ", ".join(c["owns"]), "accept: " + accept_of(c)]
    steps = "\n".join(f"{i}. {s}" for i, s in enumerate(c["steps"], 1))
    after = ("This card starts after: " + ", ".join(c["after"]) + " (merged first; build on main as it is then).\n\n"
             if c["after"] else "")
    return ("\n".join(head) + "\n\n" + BRIEF + "\n\n" + c["title"] + "\n\n" + after + COMMON + "\n\nSteps, in order:\n" +
            steps + "\n\nTest to write first: " + c["test"] + "\n\nOut of scope: " + c["out"] + "\n\n" + TAIL + "\n")


def run_card_mod():
    sys.path.insert(0, "/home/ngom/mission-control")
    sys.path.insert(0, "/home/ngom/mission-control/apps/factory-control")
    import run_card  # noqa: E402
    assert hasattr(run_card, "parse_card_fields") and hasattr(run_card, "resolve_repo")
    return run_card


_PKGS = None


def workspace_pkgs():
    global _PKGS
    if _PKGS is None:
        out = subprocess.run(["pnpm", "-r", "ls", "--depth", "-1", "--json"], cwd=REPO + "/aux", capture_output=True,
                             text=True, check=True).stdout
        _PKGS = {p["name"] for p in json.loads(out)}
    return _PKGS


def parse(c, rc):
    body = body_of(c)
    owns, accept = rc.parse_card_fields(body)
    return body, owns, accept, rc.resolve_repo(body, "/x")


def check():
    rc = run_card_mod()
    keys = [c["key"] for c in CARDS]
    assert len(keys) == len(set(keys)), "duplicate key"
    for c in CARDS:
        k = c["key"]
        body, owns, accept, repo = parse(c, rc)
        lines = body.split("\n")
        assert lines[0] == f"repo: {REPO}" and lines[1].startswith("owns: ") and lines[2].startswith("accept: "), k
        assert lines[3] == "", k
        stray = FIELD_TOKENS.search("\n".join(lines[3:]))
        assert stray is None, (k, stray.group(0) if stray else "")
        assert owns and owns == c["owns"], (k, owns)
        assert LEARN in owns, k
        assert accept == accept_of(c) and accept.endswith("&& echo accept-ok"), (k, accept)
        assert "pwsh" not in accept and ".ps1" not in accept, k
        assert repo == REPO, k
        assert any(re.search(r"(test|\.test\.)", o) for o in owns), (k, "owns no test file")
        assert c["title"].split(":")[0].endswith("(v0.11.1)"), k
        filters = re.findall(r"--filter (\S+)", accept)
        assert filters and set(filters) <= workspace_pkgs(), (k, set(filters) - workspace_pkgs())
        for a in c["after"]:
            assert a in keys and keys.index(a) < keys.index(k), (k, a)
        assert all(not re.search(r"R7[67]\b|R81\b", s) for s in [c["title"]]), k
    # every v0.11.1 item is on some card
    items = {"D42", "D43", "D44", "D45", "D46", "D47", "D48", "D49", "D50", "D51", "R78", "R79", "R80"}
    seen = set(re.findall(r"[DR]\d\d", " ".join(c["title"] for c in CARDS)))
    assert items <= seen, items - seen
    assert all(c.get("who", WHO) == "t3-claude" for c in CARDS)
    # cards that own the same file are chained (one waits, directly or through others, for the other)
    def ancestors(k, acc=None):
        acc = set() if acc is None else acc
        for a in next(c for c in CARDS if c["key"] == k)["after"]:
            if a not in acc:
                acc.add(a)
                ancestors(a, acc)
        return acc
    for i, a in enumerate(CARDS):
        for b in CARDS[i + 1:]:
            shared = (set(a["owns"]) & set(b["owns"])) - {LEARN}
            if shared:
                assert a["key"] in ancestors(b["key"]) or b["key"] in ancestors(a["key"]), (a["key"], b["key"], shared)
    return rc


def create(topic):
    rc = run_card_mod()
    only = set(ARGS[ARGS.index("--only") + 1].split(",")) if "--only" in ARGS else None
    for c in CARDS:
        if only is not None and c["key"] not in only:
            continue
        body, owns, accept, repo = parse(c, rc)
        assert owns and accept.endswith("accept-ok") and repo == REPO, c["key"]
        cmd = ["hermes", "kanban", "--board", BOARD, "create", c["title"][:118], "--assignee", c.get("who", WHO),
               "--workspace", "dir:" + REPO, "--body", body, "--json"]
        if c["after"]:
            cmd[-1:-1] = ["--initial-status", "blocked"]
        p = subprocess.run(cmd, capture_output=True, text=True)
        if p.returncode != 0 or "{" not in p.stdout:
            sys.exit(f"{c['key']}: create failed: {p.stderr or p.stdout}")
        tid = json.loads(p.stdout[p.stdout.index("{"):])["id"]
        if c["after"]:
            subprocess.run(["hermes", "kanban", "--board", BOARD, "comment", tid,
                            "Blocked: waits for the v0.11.1 card(s) " + ", ".join(c["after"]) +
                            " to merge first (they edit the same files). Unblock after their merge."],
                           capture_output=True)
        sub = subprocess.run(["hermes", "kanban", "--board", BOARD, "notify-subscribe", "--platform", "telegram",
                              f"--chat-id={CHAT_ID}", "--thread-id", topic, "--user-id", USER_ID, "--chat-type",
                              "group", "--delivery-mode", "notify+wake", tid], capture_output=True).returncode
        print(c["key"], tid, c.get("who", WHO), "blocked" if c["after"] else "ready", "sub_rc", sub)


if __name__ == "__main__":
    rc = check()
    if "--create" in ARGS:
        create(ARGS[ARGS.index("--topic") + 1])
    elif "--dry" in ARGS:
        for c in CARDS:
            body, owns, accept, repo = parse(c, rc)
            print(f"{c['key']:9} after={','.join(c['after']) or '-':18} owns={len(owns):2} body={len(body):5} "
                  f"accept-ok={accept.endswith('accept-ok')} repo-ok={repo == REPO} filters="
                  f"{','.join(f.split('/')[1] for f in re.findall(r'--filter (\S+)', accept))}  | {c['title']}")
        print(f"# {len(CARDS)} cards, builder {WHO}; parser check ok; every --filter matches a workspace package")
    elif "--show" in ARGS:
        k = ARGS[ARGS.index("--show") + 1]
        print(body_of(next(c for c in CARDS if c["key"] == k)))
    else:
        sys.exit((__doc__ or "") + "\n(dry-run draft: pass --dry or --show <key>)")
