"""Kheira v1.0.4 card script. Cheng 4 Dec: "Once you compile all the bugs run the fixes immediately" after the effibit01 detailed test
(docs/e2e-effibit01/2026-12-04/). Items: D79 D80 D83 D84 D85 D86 D87 D88 D89 D90 R110 O9.
Usage: python3 scripts/v104_cards.py [--create] [--only=key]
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
CARDS = [
 dict(key="extlink", who="t3-claude", pts=5, after=[],
  title="D80 D83 D86 (Kheira v1.0.4): opening a page never loops; add-on link errors end the step plainly, no EPIPE storm",
  owns=[f"{P}/aux-node/src/browser_ext.ts", f"{P}/aux-node/src/browser_ext*.test.ts", f"{P}/aux-node/src/panes.ts", f"{P}/aux-node/src/panes*.test.ts",
        f"{P}/aux-node/src/pane_route.ts", f"{P}/aux-node/src/pane_route*.test.ts", f"{P}/mission/src/browserext/service.ts",
        f"{P}/mission/src/browserext/*.test.ts", LEARN],
  accept=f"{F} --filter @trellis/aux-node --filter @trellis/mission test && echo accept-ok",
  steps=["Why (the owner's test on effibit01, 4 Dec): opening ANY new page fails - the agent's pane_open and the owner's Open app both end "
         "with 'Maximum call stack size exceeded' (HTTP 502 E_OPEN_FAILED on open-app); the aux log has RangeError at browser_ext.ts (the pane "
         "proxy's open calls b.open(rest) and seems to wrap itself). The add-on link logs 'browser extension: frame/action/nav: read EPIPE' "
         "about 20 times a minute and recovers; once an agent action failed with EPIPE and the chat turn never ended (D83). " + EFF + " " +
         ROW.format(ids="D80|D83|D86") + " Find code with Trail: trail ask 'browser extension pane proxy open', trail callers attachExistingTab, "
         "trail ask 'browser extension frame request pipe'.",
         "Fix: (a) the open path calls the real opener once, never itself (test: wrapping twice still opens one pane; open with the add-on "
         "paired and with it gone both return within 10 s). (b) find why the add-on pipe calls get EPIPE (a request written after the "
         "add-on side closed or a per-request connection that is not kept): one connection per add-on with reconnect, and no request on a "
         "closed socket; a failing add-on call returns a plain error within its timeout so the agent step and chat turn end (test with a "
         "fake add-on that closes mid-call). (c) frame polling does not log a warning per failed frame; one line when the link goes down and "
         "one when it is back.",
         "Tests first. Run the unit tests in a subagent as your brief says."],
  test="pane open through the proxy opens exactly one pane and never recurses; fake add-on closing mid-call -> plain error, turn ends; link down/up logged once each",
  out="the add-on's picture (card shot); pages (card pageui); any change on effibit01 or ryzen."),
 dict(key="shot", who="t3-claude", pts=3, after=[],
  title="D84 (Kheira v1.0.4): the overlord's picture of an add-on tab never redraws the owner's tab (no flipping)",
  owns=[f"{P}/browser-ext/src/debugger_driver.ts", f"{P}/browser-ext/src/debugger_driver*.test.ts", f"{P}/browser-ext/src/snapshot.ts",
        f"{P}/browser-ext/src/snapshot*.test.ts", f"{P}/browser-ext/test/**", f"{P}/browser-ext/static/manifest.json", LEARN],
  accept=f"{F} --filter @trellis/browser-ext test && echo accept-ok",
  steps=["Why (the owner, 4 Dec, many times): 'the canvas it flipping', 'the screen keep refreshing', 'the flipping happened when ever i "
         "show overlord'. " + ROW.format(ids="D84|D81|D82") + " Find code with Trail: trail ask 'debugger tab driver shot capture screenshot'.",
         "Fix as the D84 row says: shot() must not touch the page - recompress the last screencast frame in the add-on (OffscreenCanvas, JPEG "
         "at the asked quality, within the size limit) instead of Page.captureScreenshot with clip.scale; if no frame yet, wait for the next "
         "screencast frame (max 3 s). Bump the add-on version in manifest.json.",
         "Tests first: shot() makes no CDP call to Page.captureScreenshot; returns the last frame resized; no frame -> waits for one. Run the "
         "unit tests in a subagent as your brief says."],
  test="shot() never calls Page.captureScreenshot; uses the last screencast frame; size stays the tab's size",
  out="the aux side (card extlink); any change on effibit01 or ryzen."),
 dict(key="chat", who="t3-agy", pts=3, after=[],
  title="D85 D79 (Kheira v1.0.4): one answer on screen per question on the minion page; add-on shows approval time-out",
  owns=[f"{S}/assist-panel.mjs", f"{S}/assist-panel*.test.mjs", f"{P}/mission/src/minionui/**", f"{P}/browser-ext/src/sidepanel.ts",
        f"{P}/browser-ext/src/sidepanel*.test.ts", f"{P}/mission/src/ui/d85*.static.test.ts", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/browser-ext test && echo accept-ok",
  steps=["Why (the owner, 4 Dec, effibit01's own Kheira page): 'i sent what app is open and i got 2 similar responds instead of one'; the "
         "test then saw the answer 3 times on screen while the chat history holds it once. " + ROW.format(ids="D85|D79") + " Find code with "
         "Trail: trail ask 'assist panel merge messages poll', trail ask 'minion page assist post reply msg_id'.",
         "D85: the minion page's chat POST answers with msg_id m-<time> while the history row of the same reply is c<n>-<time>; the shared "
         "panel adds the POST reply and then the polled row again. Fix both ends: the POST returns the history row's id, and the panel never "
         "shows two agent lines with the same text for the same question (dedupe by id, then by text+question). D79: the side panel reads "
         "an approval's deadline (not expires_at) and shows 'This request ran out of time'.",
         "Tests first: one send + three polls -> one agent line; side panel approval past its deadline -> ran out of time. " + BRIDGE +
         " Run the unit tests in a subagent as your brief says."],
  test="send once, poll 3x -> exactly one agent line; POST reply id == history id; side panel shows time-out from deadline",
  out="polling rate and Close app (card pageui); any change on effibit01 or ryzen."),
 dict(key="pageui", who="t3-agy", pts=3, after=["chat"],
  title="D86 D88 D91 (Kheira v1.0.4): pages poll lightly; Close app for add-on tabs; no dead pane in the picker",
  owns=[f"{S}/operate.mjs", f"{S}/minion-operate.mjs", f"{S}/learn.mjs", f"{S}/live-feed.mjs", f"{S}/canvas-slots.mjs", f"{S}/*.test.mjs",
        f"{P}/mission/src/ui/**", f"{P}/mission/src/canvasstate/**", UX, LEARN],
  accept=MTEST,
  steps=["Why (the owner, 4 Dec): 'close app button missing for minion kheira when using the browser extension to attach the apps' (also "
         "for an installed Edge app). The test measured 2.5 requests/s on effibit01's page and 3.4/s on the overlord page (D51 brought it "
         "to ~1.4/s; D75 added Watch/Learn polls every 1-2 s). " + EFF + " " + ROW.format(ids="D86|D88|D91|D51|D75") + " Find code with Trail: "
         "trail ask 'pane close button canvas picker', trail ask 'learn status poll interval'.",
         "Fix: (a) a tab attached by the add-on (source browser_ext) shows Close app on the minion page and on the overlord for that minion; "
         "it detaches the tab from Kheira (the tab stays open in Edge) and says so. (b) total polling per open page back under 1.5 "
         "requests/s: Watch/Learn status only while a session is running or starting, otherwise every 15 s; no poll while the page is hidden. "
         "(c) D91 (the owner, 4 Dec, picture of the overlord Operation page, mission testrun 13 [done]): the Main Canvas picker lists "
         "'m-01M8VC4BHN8R3EZQ8Y1HB6306J steps ...' that he cannot select or close. It comes from the finished mission's kanban card, which "
         "still carries pane_id p-01M8VCE0H4H3NA8PAM37Y0RD3D (closed long ago; canvas-state has no such pane). Fix: board panes that are not "
         "live (not in the machine's pane list / canvas-state) are not listed in the pickers; never a dead entry that does nothing. No new "
         "buttons or dialogs beyond Close app (owner's design rule 4 Dec: the Kheira agent does the work, see card cleanup).",
         "Tests first with a fake API: add-on tab row has Close app -> detach call; idle page request count over 60 s < 90. Screenshots at "
         "1440x900 under docs/ux/v104/. " + BRIDGE + " Run the unit tests in a subagent as your brief says."],
  test="add-on tab shows Close app and calls detach; idle page under 1.5 req/s; hidden page makes no learn polls; a done mission card whose pane is gone adds no picker entry",
  out="chat (card chat); the detach route on the node if missing: use the existing pane close route; any change on effibit01 or ryzen."),
 dict(key="learnrun", who="t3-claude", pts=5, after=[],
  title="D86 R110 D89 (Kheira v1.0.4): skills fail plainly when a button is gone; explore covers features; add-on Watch/Learn",
  owns=[f"{P}/mission/src/learn/**", f"{P}/browser-ext/src/sidepanel_api.ts", f"{P}/browser-ext/src/sidepanel_api*.test.ts",
        "skills/starter/explore-an-app/**", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/browser-ext test && echo accept-ok",
  steps=["Why (the owner and the test, 4 Dec): a learned skill whose button is gone clicks where the button used to be and reports done; "
         "'The exploring skill just produce a few skills and stop. There are a lot of clickable features.' (6 skills saved while it listed "
         "many more); 'watch/learn not working in the browser extension. Same issue as the last time.' " + EFF + " " +
         ROW.format(ids="D86|R110|D89|D59|R106") + " Find code with Trail: trail ask 'replay step find element by label', trail ask 'explore "
         "time limit feature list', trail ask 'side panel start watch learn'.",
         "Fix: (a) replay finds each step's element by its recorded label/role/text first; when not found it stops with 'step N: <label> not "
         "found' and never clicks the old coordinates. (b) explore keeps a list of the clickable features it finds and saves one skill per "
         "feature until the list is done or the time is up (default 15 min, max 30), and its last message names what it skipped. (c) "
         "reproduce the side panel 'Learn on this tab' -> Watch/Learn against the v1.0.3 node routes with a fake node (one approval, start, "
         "record, stop, save) and fix what breaks; the side panel shows a plain reason when the node refuses.",
         "Tests first for (a)-(c). Run the unit tests in a subagent as your brief says."],
  test="replay with a missing label stops with 'step N not found', no click; explore with 12 features saves 12 skills or lists the skipped; side panel watch/learn start->stop->save against a fake node",
  out="the minion page Close app (card pageui); any change on effibit01 or ryzen."),
 dict(key="fleet", who="t3-claude", pts=5, after=[],
  title="D87 (Kheira v1.0.4): a minion rejoins the overlord by itself after sleep or network loss; aux survives a core restart",
  owns=["core/internal/tailnet/**", "core/internal/fleetd/**", "core/internal/join/**", f"{P}/aux-node/src/main.ts",
        f"{P}/aux-node/src/node.ts", f"{P}/aux-node/src/node*.test.ts", LEARN],
  accept="cd core && go test ./internal/tailnet/... ./internal/fleetd/... ./internal/join/... && cd ../aux && pnpm install --frozen-lockfile && pnpm --workspace-concurrency=1 --fail-if-no-match --filter @trellis/aux-node test && echo accept-ok",
  steps=["Why (the owner, 4 Dec): 'The overlord complain that the trellis-m-effibit01 is offline', 'Cannot test as the overlord cannot "
         "detect effibit01'. " + ROW.format(ids="D87") + " Find code with Trail: trail ask 'tsnet up authkey ephemeral', trail ask 'fleetd "
         "authkey consumed', trail ask 'aux heartbeat core pipe exit'.",
         "Found: the minion's fleet node is ephemeral, the tailnet drops it while the machine is off the network; the core needs fleetd/authkey "
         "to join again but that file is used up after the first join, so trellisd never gets READY and the boot service restarts it every 60 "
         "s; the aux hung on the dead core pipe instead of exiting or reconnecting. Fix: (a) a joined node keeps working after being offline "
         "(non-ephemeral node, or keep a reusable key sealed like cred.json, never printed or logged); if it truly cannot join, the core still "
         "starts its local side and reports 'not connected to the overlord' instead of looping. (b) redial the overlord after network loss "
         "with backoff. (c) aux: when the core pipe goes away it retries and reconnects to the restarted core, or exits so the launcher "
         "restarts it - never hangs.",
         "Tests first (fake tailnet: node dropped -> rejoin without the used key; core restart -> aux reconnects). Do not edit core/go.mod "
         "or go.sum. Run the unit tests in a subagent as your brief says."],
  test="node dropped by control -> rejoins without a used-up key; no join -> local side up + 'not connected' state; aux reconnects after core restart",
  out="any change on effibit01 or ryzen; installers."),
 dict(key="small", who="t3-agy", pts=2, after=[],
  title="D90 O9 (Kheira v1.0.4): installed Edge app attaches on the first try; JEV watch records turns on a minion",
  owns=[f"{P}/mission/src/openapp/browser_app.ts", f"{P}/mission/src/openapp/browser_app*.test.ts", f"{P}/aux-node/src/fast_route.ts",
        f"{P}/aux-node/src/fast_route*.test.ts", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node test && echo accept-ok",
  steps=["Why (the owner, 4 Dec): 'open an installed Edge app, open and attached, after second try only'; and JEV (the fast router, watch "
         "mode) recorded nothing on effibit01 after several finished chat turns. " + ROW.format(ids="D90|O9") + " Find code with Trail: "
         "trail callers openBrowserApp, trail ask 'fast route shadow record turn'.",
         "D90: the first open waits for the app window too briefly or before the add-on reports it; wait until the add-on reports the new "
         "window (up to 20 s) and attach it then. O9: find why minion chat turns (minion page and add-on chat) do not reach the fast-route "
         "watch (likely only the overlord's assist path is wrapped) and record them the same way.",
         "Tests first: window reported after 8 s -> attached on the first try; a minion chat turn -> one fast_decision recorded. Run the "
         "unit tests in a subagent as your brief says."],
  test="installed app window reported late still attaches on first open; minion chat turn records one shadow decision",
  out="everything else; any change on effibit01 or ryzen."),
 dict(key="cleanup", who="t3-claude", pts=4, after=[],
  title="R111 (Kheira v1.0.4): Kheira clears its own dead leftovers; its agents clean up when the owner asks (no button)",
  owns=[f"{P}/mission/src/cleanup/**", f"{P}/mission/src/web/routes.ts", f"{P}/mission/src/web/types.ts", f"{P}/mission/src/web/*.test.ts",
        f"{P}/tools/src/cleanup.ts", f"{P}/tools/src/cleanup*.test.ts", f"{P}/tools/src/index.ts", "skills/starter/clean-up/**", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/tools test && echo accept-ok",
  steps=["Why (the owner, 4 Dec, after a dead 'm-01M8VC... steps' entry from the finished mission testrun 13 stayed in the canvas picker and "
         "could not be selected or closed): 'Need a permanent solution that cleanup all the residue. Allow the agent of the kheira the ability "
         "to clean up when asked'. Then: 'No need the clean up button, new design principle use agent in kheira to do the work' - so NO new "
         "page button or dialog; the agent does it. " + ROW.format(ids="R111|R68|D91|D49") + " Find code with Trail: trail ask 'cleanup "
         "missions archive', trail ask 'stale mission pane', trail ask 'register agent tool', trail callers isStaleMissionPane.",
         "Build: (a) a leftovers finder (mission/src/cleanup) on each machine: references to panes that no longer exist (mission cards, canvas "
         "slots, minion pane rows), exploring/watch sessions with no live pane or past their limit, pending approvals whose request ended, a "
         "chat marked working with no running turn; and live apps opened by finished missions. (b) dead references are cleared automatically "
         "when found (on start and every 10 min, cheap), each recorded once; live apps are never closed automatically (R68). (c) routes for "
         "the agent: GET leftovers (overlord: all machines, grouped by machine), POST clean (ids), recorded with who and when. (d) an agent tool "
         "'cleanup' (list, then clean the given ids), available to the chat agents on the overlord and on minions: dead references need no "
         "approval; live apps need the owner's yes through the normal approval; apps the owner opened and tabs he attached are cleaned only "
         "when he names them. (e) a starter skill 'clean-up' tells agents to use the tool when the owner asks ('clean up', 'close everything "
         "the missions left open'): list what will be cleared in plain words, then do it.",
         "Tests first: done mission card with a gone pane -> found and cleared automatically, picker data no longer lists it; agent tool lists "
         "a live mission app and closes it only after approval; owner tab never closed unless named; no new page button. Run the unit tests "
         "in a subagent as your brief says."],
  test="dead pane refs cleared automatically; agent cleanup tool: list, approval for live apps, never closes owner tabs unless named; no page UI added",
  out="page buttons or dialogs (the owner does not want them); the pages' polling and Close app (card pageui); any change on effibit01 or ryzen."),
 dict(key="sidefix", who="t3-agy", pts=1, after=["chat"],
  title="D79b (Kheira v1.0.4): add-on approval time-out reads the epoch-ms deadline; side panel keeps the owner's scroll",
  owns=[f"{P}/browser-ext/src/sidepanel.ts", f"{P}/browser-ext/src/sidepanel*.test.ts", LEARN],
  accept=f"{F} --filter @trellis/browser-ext test && echo accept-ok",
  steps=["Why: two review findings on the merged v1.0.4 chat card (D85 D79). " + ROW.format(ids="D79") + " Find code with Trail: trail ask "
         "'side panel approval deadline', trail ask 'side panel render chat scroll'.",
         "(1) withApprovalDeadlines copies approval.deadline into expires_at as if it were an ISO string, but a node approval's deadline is "
         "epoch milliseconds (mission/src/assist/approvals.ts, pane/src/controller/act.ts): accept both (number = epoch ms, string = ISO), so "
         "'This request ran out of time' really shows. (2) while an approval is pending, applyPoll re-renders the chat every 1.5 s and "
         "renderChat scrolls to the bottom each time: re-render only when something changed, and scroll to the bottom only when the owner "
         "was already at the bottom or a new message arrived.",
         "Tests first: epoch-ms deadline in the past -> ran out of time; unchanged poll -> no re-render, scroll kept. Run the unit tests in a "
         "subagent as your brief says."],
  test="epoch-ms and ISO deadlines both show the time-out; an unchanged poll does not re-render or move the scroll",
  out="everything else; any change on effibit01 or ryzen."),
 dict(key="jevmin", who="t3-claude", pts=2, after=[],
  title="O9 (Kheira v1.0.4): JEV watch records the minion page chat and the add-on chat turns",
  owns=[f"{P}/aux-node/src/wire_ui_minion.ts", f"{P}/aux-node/src/wire_ui_minion*.test.ts", f"{P}/aux-node/src/fast_route.ts",
        f"{P}/aux-node/src/fast_route*.test.ts", LEARN],
  accept=f"{F} --filter @trellis/aux-node test && echo accept-ok",
  steps=["Why (the owner, 4 Dec: 'is the jev working?' on effibit01): JEV (the fast router, watch mode) recorded nothing on effibit01 after "
         "several finished chat turns. " + ROW.format(ids="O9") + " Cause found by the v1.0.4 card small (t_8fa7d31b): wireUiMinion in "
         "aux-node/src/wire_ui_minion.ts already wraps the fleet agent_turn with createFastRoute, but wireMinionPages and createMinionChat in "
         "the same file (minion page chat and the add-on side panel chat, POST /mission/api/assist) call w.turns().turn(...) directly, "
         "without the fast route. Find code with Trail: trail callers createFastRoute, trail ask 'minion chat turn'.",
         "Fix: route those turns through the same createFastRoute wrapper (watch mode records one fast_decision per finished turn; it never "
         "changes the answer), sharing one wrapper per node.",
         "Tests first: a minion page chat turn and an add-on chat turn each record one shadow decision; the answer is unchanged. Run the unit "
         "tests in a subagent as your brief says."],
  test="minion page chat turn and add-on chat turn each record one fast_decision; answers unchanged",
  out="everything else; any change on effibit01 or ryzen."),
 dict(key="explore2", who="t3-claude", pts=3, after=["learnrun"],
  title="R110b (Kheira v1.0.4): exploring really sweeps the feature list (one skill per feature), 15/30 min on every path",
  owns=[f"{P}/mission/src/assist/explore_chat.ts", f"{P}/mission/src/assist/explore_chat*.test.ts", f"{P}/mission/src/learn/explore.ts",
        f"{P}/mission/src/learn/explore*.test.ts", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node test && echo accept-ok",
  steps=["Why (the owner, 4 Dec: 'The exploring skill just produce a few skills and stop. There are a lot of clickable features.'; the test "
         "saved 6 skills on God's Eye View). Review of the merged v1.0.4 card learnrun found the coverage part is not wired: the Agent Chat "
         "path still passes 10/15 min (assist/explore_chat.ts EXPLORE_CHAT_DEFAULT_MINUTES / MAX, then wire_learn.ts exploreLimitMs(hint.minutes)), "
         "and FeatureList / sweepFeatures in learn/explore.ts have no runtime caller. " + ROW.format(ids="R110") + " Find code with Trail: "
         "trail callers sweepFeatures, trail callers exploreLimitMs, trail ask 'explore chat minutes'.",
         "Fix: (a) 15 min default and 30 min max on every path (Agent Chat, minion page chat, add-on chat, Watch/Learn panel), the owner's own "
         "'for N minutes' still wins within the max. (b) the running explore session builds the feature list from what it finds (menus, "
         "panels, toggles, tabs) and calls the sweep so each feature gets its own saved skill, until the list is done or time is up; its last "
         "message lists saved and skipped features.",
         "Tests first: chat explore without minutes -> 15 min limit; 'for 40 minutes' -> 30; a fake app with 12 features -> sweep runs at "
         "runtime and saves 12 skills (or lists the skipped). Run the unit tests in a subagent as your brief says."],
  test="every explore path uses 15/30 min; the live explore session calls the feature sweep and saves one skill per feature or lists skipped",
  out="everything else; any change on effibit01 or ryzen."),
 dict(key="followups", who="t3-claude", pts=3, after=["small", "jevmin", "cleanup"],
  title="v1.0.4 follow-ups: attach keeps its 20 s limit; explore turns under JEV; agent sees add-on tabs; flaky pane test",
  owns=[f"{P}/mission/src/openapp/browser_app.ts", f"{P}/mission/src/openapp/browser_app*.test.ts", f"{P}/aux-node/src/wire_ui_minion.ts",
        f"{P}/aux-node/src/wire_ui_minion*.test.ts", f"{P}/aux-node/src/panes.ts", f"{P}/aux-node/src/panes*.test.ts", f"{P}/tools/src/pane.ts",
        f"{P}/tools/src/pane*.test.ts", f"{P}/pane/src/**/*.test.ts", f"{P}/aux-node/src/wire_ui_overlord.ts",
        f"{P}/aux-node/src/wire_ui_overlord*.test.ts", f"{P}/browser-ext/static/sidepanel.html", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/tools --filter @trellis/pane --filter @trellis/browser-ext test && echo accept-ok",
  steps=["Why (the owner, 4 Dec: 'Fix all new discovery and dont push anything to the next batch'): these are the non-blocking findings and "
         "side discoveries of the v1.0.4 reviews and merges, fixed now. " + ROW.format(ids="D90|O9|D85") + " Find code with Trail: trail "
         "callers openBrowserApp, trail ask 'explore ask turn minion chat', trail ask 'agent pane_list add-on tab'.",
         "(1) D90 review: openBrowserApp's 20 s / totalMs deadline is only checked between attempts, so an attach that starts just before it "
         "can overrun by the add-on's 6 s look or the 15 s load wait: give each attempt only the time that is left. (2) O9 review: in "
         "aux-node/src/wire_ui_minion.ts exploreAsk's turn callback still calls turns().turn directly, so 'explore ...' messages in the minion "
         "page chat and the add-on chat stay outside the JEV watch: route it through the same fast-route wrapper (watch only, answer "
         "unchanged). (3) D85: once, right after a restart, the minion agent answered 'No apps are open ... the God's Eye View pane is gone' "
         "while the add-on tab was attached: make sure the agent's pane list always includes add-on tabs (also while the add-on link is "
         "reconnecting: say 'reconnecting' rather than 'gone'). (4) the pane package has a flaky test: the merge checks saw 'pane: pass 312 "
         "fail 1' twice, passing on retry. Run the pane tests 3 times in a row, one at a time under nice -n 19 (never in parallel), find the flaky test and make it "
         "deterministic (no real timers or wall-clock races). (5) R110b review: the overlord waits at most 20 minutes for a minion's agent "
         "turn (createAgentTurnRemote timeoutMs in aux-node/src/wire_ui_overlord.ts) while exploring may now run 30: an explore turn sent "
         "from the overlord chat waits up to the explore max plus 5 minutes. (6) R110b review: the add-on side panel label '10 min cap' "
         "(browser-ext/static/sidepanel.html) says 15 min now.",
         "Tests first for (1)-(3); for (4) name the test and the cause in your notes. Run the unit tests in a subagent as your brief says."],
  test="attach attempts never pass the total limit; explore turns from minion/add-on chat record one fast_decision; pane_list includes add-on tabs (reconnecting state); pane tests pass 3/3 in a row; overlord waits explore max + 5 min for a minion explore turn; side panel says 15 min",
  out="everything else; any change on effibit01 or ryzen."),
 dict(key="cleanup2", who="t3-claude", pts=3, after=["cleanup"],
  title="R111b (Kheira v1.0.4): clean-up also finds and clears dead canvas slots, stuck sessions, ended approvals, stuck chats",
  owns=[f"{P}/mission/src/cleanup/**", f"{P}/aux-node/src/missions.ts", f"{P}/aux-node/src/cleanup*.ts", f"{P}/aux-node/src/cleanup*.test.ts",
        f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/aux-node/src/wire_ui_minion.ts",
        f"{P}/aux-node/src/wire_ui_overlord.ts", f"{P}/aux-node/src/wire_services.ts", f"{P}/mission/src/canvasstate/**",
        f"{P}/mission/src/assist/approvals.ts", f"{P}/mission/src/assist/approvals*.test.ts", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node test && echo accept-ok",
  steps=["Why: review of the merged v1.0.4 clean-up card (R111, cycle 3): only kanban card panes and live mission apps are bound on the "
         "node; the other kinds the owner's request covers ('cleanup all the residue') list and clear nothing in the product. "
         + ROW.format(ids="R111") + " Read the learnings 2026-12-04-r111-clean-up-*.md first. Find code with Trail: trail callers "
         "createNodeCleanup, trail callers bindCleanup, trail ask 'canvas slots pane gone', trail ask 'learn session active list', trail ask "
         "'chat approval pending list', trail ask 'assist working flag'.",
         "Bind a real source and clearer on the node (overlord and minion) for each remaining kind: canvas slots on gone panes "
         "(canvasstate slots), minion pane rows a machine no longer has, exploring/watch sessions with no live pane or past their limit "
         "(wire_learn sessions), pending approvals whose request ended (approvals store), a chat marked working with no running turn. Dead "
         "references clear automatically through the existing sweeper (recorded once each); never close a live app automatically (R68); "
         "the agent tool lists them. Same agent-first rule: no page buttons.",
         "Tests first, through the real node wiring (startMissions / the agent bus, not only fakes): each kind found and cleared, live "
         "things untouched. Run the unit tests in a subagent as your brief says."],
  test="each leftover kind (canvas slot, minion pane row, stuck session, ended approval, stuck chat) is found and cleared through the real node wiring; live things untouched",
  out="page buttons; any change on effibit01 or ryzen."),
 dict(key="livecanvas", who="t3-claude", pts=3, after=[],
  title="D92 (Kheira v1.0.4): the minion page canvas shows an add-on tab again after the add-on link drops and comes back",
  owns=[f"{P}/aux-node/src/panes.ts", f"{P}/aux-node/src/panes*.test.ts", f"{P}/aux-node/src/browser_ext.ts", f"{P}/aux-node/src/browser_ext*.test.ts",
        f"{P}/canvas/src/server/**", f"{P}/canvas/static/app.mjs", f"{P}/canvas/static/lib/**", f"{P}/aux-node/src/wire_ui_minion.ts",
        f"{P}/aux-node/src/wire_ui_minion*.test.ts", LEARN],
  accept=f"{F} --filter @trellis/aux-node --filter @trellis/canvas test && echo accept-ok",
  steps=["Why (found live on effibit01 with v1.0.4, 4 Dec 21:05): God's Eye View attached through the Edge add-on (pane x-...). The "
         "minion's own page canvas showed the picture, then went blank ('Select an active pane to watch live frames') and stayed blank, "
         "also after a page reload. At the same moment the aux log had 'browser extension: the link to Trellis on this machine is down "
         "(frame: read EPIPE)' then '... is back'. After that: /canvas/api/panes on the minion keeps showing last_seq rising (frames reach "
         "the node), the overlord's /mission/api/minion-panes/frame picture is fine, but GET /canvas/<node_id>/<pane_id>/stream on the "
         "minion returns 200 and NO bytes (with node 'n-local' it returns one live.overlay pane_closed reason unknown_pane). So the live "
         "frame stream that the page canvas reads is not fed again after the add-on link comes back. " + ROW.format(ids="D92") +
         " Find code with Trail: trail ask 'live subscribe browser extension frames', trail callers wireBrowserExt, trail ask 'canvas stream "
         "route', trail skeleton aux-node/src/panes.ts (reconnectTimer, live.subscribe closed).",
         "Fix: after the add-on link drops and comes back (and after any live.subscribe close), frames of add-on tabs flow again to "
         "/canvas/<node>/<pane>/stream within 5 s, and a page that opens the stream later gets the latest frame at once. The overlord "
         "picture path must stay as it is (no redraw of the owner's tab, D84). Also check the minion page canvas key (node id vs n-local) "
         "gives the same stream.",
         "Tests first: a test that drops the add-on link (EPIPE) mid-stream, brings it back, and asserts new frames arrive on the stream; "
         "a test that a stream opened after the drop gets frames. Run the unit tests in a subagent as your brief says, one at a time under "
         "nice -n 19 (never in parallel)."],
  test="frames reach /canvas/<node>/<pane>/stream again within 5 s after the add-on link drops and returns; a late stream gets the latest frame",
  out="page buttons; any change on effibit01 or ryzen."),
 dict(key="explorefix", who="t3-claude", pts=3, after=[],
  title="D93 (Kheira v1.0.4): the agent's stop works during exploring; 'explore <url>' explores that page, not the attached tab",
  owns=[f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/mission/src/assist/explore_chat.ts",
        f"{P}/mission/src/assist/explore_chat*.test.ts", f"{P}/mission/src/learn/**", f"{P}/tools/src/app_learn*.ts", f"{P}/tools/src/learn*.ts",
        f"{P}/aux-node/src/wire_ui_minion.ts", f"{P}/aux-node/src/wire_ui_minion*.test.ts", LEARN],
  accept=f"{F} --filter @trellis/aux-node --filter @trellis/mission --filter @trellis/tools test && echo accept-ok",
  steps=["Why (found live on effibit01 with v1.0.4, 4 Dec 21:06-21:14, God's Eye View attached through the Edge add-on): (a) owner chat "
         "'explore the God's Eye View app for 8 minutes ...' ran and saved 6-7 skills, but the agent said 'The explore session's stop call "
         "is hitting an internal error, but the session auto-ends at the time limit' - the agent's own stop (app_learn stop on a Kheira "
         "explore watch, changed by R110b to set wrapUp and keep the session so the sweep runs) answers an error; nothing about it is in "
         "the aux log. (b) owner chat 'explore https://example.com for 2 minutes' was approved as 'Explore God's Eye View on EffiBit01' and "
         "ran on the attached God's Eye View tab; the agent said opening a new pane is refused while exploring. " + ROW.format(ids="D93") +
         " Read the R110b learnings first. Find code with Trail: trail ask 'app_learn stop wrapUp explore', trail callers exploreAsk, "
         "trail ask 'explore approval text pane', trail skeleton aux-node/src/wire_learn.ts.",
         "Fix (a): the agent's stop during a Kheira explore succeeds (ends looking, runs the feature sweep, saves skills, reports what was "
         "skipped) and never answers an internal error; any error is logged in the aux log with its cause. Fix (b): 'explore <url>' opens "
         "that url in a new pane first (as Open app does) and explores it; the approval names that app; only 'explore' without a url or app "
         "name uses the attached/current pane.",
         "Tests first, through the real wiring (wireLearn + the explore chat path): agent stop mid-explore returns ok and the sweep runs; "
         "explore <url> approval text and pane are the url's. Run the unit tests in a subagent, one at a time under nice -n 19."],
  test="agent stop during explore returns ok and the sweep saves skills; 'explore https://example.com' explores a new example.com pane and its approval names it",
  out="page buttons; any change on effibit01 or ryzen."),
 dict(key="skillstate", who="t3-claude", pts=3, after=[],
  title="D94 (Kheira v1.0.4): learned skills check the screen first: no re-click of an open panel, a switch already ON is done",
  owns=[f"{P}/mission/src/learn/**", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/tools/src/learn*.ts",
        f"{P}/tools/src/app_learn*.ts", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/tools test && echo accept-ok",
  steps=["Why (Cheng 4 Dec: 'why turning on live flight still sometime not able to do it'): the learned skill 'God's Eye View: Turn on "
         "live flight' on effibit01 is a plain recorded click list: (1) go to the start url, (2) click button 'DATA LAYERS', (3) click "
         "button 'Live Flights: OFF', (4) click 'DATA LAYERS'. Replay fails whenever the screen is not exactly as when it was recorded: "
         "if the layers panel is already open, step 2 closes it and step 3 finds nothing; if Live Flights is already ON there is no "
         "'Live Flights: OFF' button and the run ends 'failed' although the goal is met (seen in the v1.0.4 test A11). This is general, not "
         "God's Eye View specific (Cheng: God's Eye View is only a test app; never hard-code an app). " + ROW.format(ids="D94") +
         " Find code with Trail: trail ask 'learned skill replay click target', trail callers runLearned, trail ask 'learn record toggle "
         "label', trail skeleton mission/src/learn.",
         "Fix in replay (and record what replay needs): (a) before clicking an opener step (a click whose only effect was to reveal the "
         "next step's target), first look for the next target; if it is already visible, skip the opener; skip the matching closer when the "
         "panel was already open. (b) a switch whose recorded label changes state (text like 'X: OFF' -> 'X: ON', aria-pressed/checked "
         "false -> true): if the screen already shows the end state, the step is done (status ok, note 'already on'); if it shows the start "
         "state, click it; after clicking, check the end state appears. (c) a run reports plainly which step failed and what the screen "
         "showed instead. Old skills keep working (no re-record needed).",
         "Tests first, with a fake page: layers panel already open; switch already ON (run ok, nothing clicked); switch OFF (clicked, end "
         "state checked); target missing (plain failure naming the step). Run the unit tests in a subagent, one at a time under nice -n 19."],
  test="replay skips an opener when its target is already visible; a switch already ON ends ok without a click; a missing target fails naming the step",
  out="page buttons; any change on effibit01 or ryzen; anything God's Eye View specific."),
 dict(key="skilldirect", who="t3-claude", pts=3, after=["skillstate"],
  title="D95 (Kheira v1.0.4): a learned skill uses the app's direct way (an address setting) first; clicks are the fallback",
  owns=[f"{P}/mission/src/learn/**", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/tools/src/learn*.ts", f"{P}/tools/src/app_learn*.ts", f"{P}/mission/src/assist/explore_chat.ts", f"{P}/mission/src/assist/explore_chat*.test.ts", f"{P}/browser-ext/src/**", f"{P}/browser-ext/test/**", LEARN], accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/tools --filter @trellis/browser-ext test && echo accept-ok",
  steps=["Why: Cheng 4 Dec approved a better way for ALL learned skills (owner-taught and saved by exploring): skills are goals, the app's direct way first, a test run when saved, and self-repair. Card skillstate (D94, merged before this) made a skill store its goal + end state, check page structure (never pixels) and hand a mismatch to the agent (needs_agent). Never hard-code any app (God's Eye View is only a test app). Read the D94 learning first. Find code with Trail: trail ask 'learned skill goal end state', trail callers runLearned, trail ask 'explore save skill', trail ask 'read_ops data calls recorded'. " + ROW.format(ids="D95") + "",
         "At record time (owner Watch/Learn and exploring), when a step changes the page address in a stable way (a query or hash "
         "parameter appears or changes, e.g. a layer flag) and the goal's end state is then confirmed, store that as the skill's direct "
         "way: the address change to apply. At run time: if the skill has a direct way, apply it (navigate the same pane to the current "
         "address with only that parameter changed, keeping everything else) and confirm the end state from page structure; if not "
         "confirmed within 5 s, fall back to the steps, then to the agent (needs_agent). Never use recorded data calls that write; only "
         "address changes count as a direct way.",
         "Tests first with a fake app whose switch also changes a hash parameter: record stores the direct way; run applies it, keeps the "
         "other parameters, confirms the end state without clicks; a direct way that does not confirm falls back to the steps. Unit tests "
         "in a subagent, one at a time under nice -n 19."],
  test="a skill whose switch changes the address runs by address change and confirms the end state; failed direct way falls back to steps",
  out="page buttons; any change on effibit01 or ryzen; anything app specific; data calls that write."),
 dict(key="skillverify", who="t3-claude", pts=3, after=["skilldirect"],
  title="D96 (Kheira v1.0.4): each skill saved by exploring or Watch/Learn gets one test run; marked working only if goal met",
  owns=[f"{P}/mission/src/learn/**", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/tools/src/learn*.ts", f"{P}/tools/src/app_learn*.ts", f"{P}/mission/src/assist/explore_chat.ts", f"{P}/mission/src/assist/explore_chat*.test.ts", f"{P}/browser-ext/src/**", f"{P}/browser-ext/test/**", LEARN], accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/tools --filter @trellis/browser-ext test && echo accept-ok",
  steps=["Why: Cheng 4 Dec approved a better way for ALL learned skills (owner-taught and saved by exploring): skills are goals, the app's direct way first, a test run when saved, and self-repair. Card skillstate (D94, merged before this) made a skill store its goal + end state, check page structure (never pixels) and hand a mismatch to the agent (needs_agent). Never hard-code any app (God's Eye View is only a test app). Read the D94 learning first. Find code with Trail: trail ask 'learned skill goal end state', trail callers runLearned, trail ask 'explore save skill', trail ask 'read_ops data calls recorded'. " + ROW.format(ids="D96") + "",
         "After a skill is saved (exploring sweep or owner Watch/Learn), run it once in the same pane from the skill's start (fresh "
         "start: its start address), unless it is unsafe: a skill whose steps or names save, send, submit, buy, pay, delete, remove, "
         "upload or type into a password field is never test-run (status 'untested: may change data'). Result per skill in its file: "
         "'working' (goal confirmed), or 'not working yet' with the plain reason (which step, what the page showed). Exploring's closing "
         "message and the learn list show this status; the agent only uses 'working' skills without asking, and says so when it uses "
         "one that is 'not working yet'. The test runs count inside the explore time limit (sweep first, then tests while time is left; "
         "the rest stay 'untested').",
         "Tests first: a safe skill is test-run and marked working; a failing one is marked not working yet with the reason; an unsafe one "
         "is never run; the closing message lists the statuses. Unit tests in a subagent, one at a time under nice -n 19."],
  test="safe new skills are test-run once and marked working / not working yet with reason; unsafe skills never run; statuses shown",
  out="page buttons; any change on effibit01 or ryzen; anything app specific."),
 dict(key="skillrepair", who="t3-claude", pts=3, after=["skillverify"],
  title="D97 (Kheira v1.0.4): when the agent finishes a skill's goal another way, the skill's steps are updated (old kept)",
  owns=[f"{P}/mission/src/learn/**", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/tools/src/learn*.ts", f"{P}/tools/src/app_learn*.ts", f"{P}/mission/src/assist/explore_chat.ts", f"{P}/mission/src/assist/explore_chat*.test.ts", f"{P}/browser-ext/src/**", f"{P}/browser-ext/test/**", LEARN], accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/tools --filter @trellis/browser-ext test && echo accept-ok",
  steps=["Why: Cheng 4 Dec approved a better way for ALL learned skills (owner-taught and saved by exploring): skills are goals, the app's direct way first, a test run when saved, and self-repair. Card skillstate (D94, merged before this) made a skill store its goal + end state, check page structure (never pixels) and hand a mismatch to the agent (needs_agent). Never hard-code any app (God's Eye View is only a test app). Read the D94 learning first. Find code with Trail: trail ask 'learned skill goal end state', trail callers runLearned, trail ask 'explore save skill', trail ask 'read_ops data calls recorded'. " + ROW.format(ids="D97") + "",
         "When a run returns needs_agent and the agent then reaches the goal (end state confirmed), record the agent's pane actions of "
         "that turn (as Watch/Learn records) and save them as the skill's new steps, version + 1; keep the previous version in the skill "
         "folder; the next run takes the new fast path. Tell the owner in one plain line ('I updated the skill X: the page had changed'). "
         "Never repair from a run whose goal was not confirmed, and never from actions that save, send, delete or type passwords. A skill "
         "marked 'not working yet' becomes 'working' after a confirmed repair.",
         "Tests first: needs_agent + confirmed goal -> new steps saved, version bumped, old kept, next run uses them; unconfirmed goal -> "
         "no change. Unit tests in a subagent, one at a time under nice -n 19."],
  test="a confirmed agent finish rewrites the skill steps (old version kept) and the next run uses them; no repair without a confirmed goal",
  out="page buttons; any change on effibit01 or ryzen; anything app specific."),
 dict(key="extlink2", who="t3-claude", pts=3, after=["skillrepair"],
  title="D98 (Kheira v1.0.4): the add-on link to Kheira stops dropping every few minutes (frame/overlay read EPIPE)",
  owns=[f"{P}/aux-node/src/browser_ext.ts", f"{P}/aux-node/src/browser_ext*.test.ts", f"{P}/mission/src/browserext/**", f"{P}/browser-ext/src/**",
        f"{P}/browser-ext/test/**", f"{P}/aux-node/src/panes.ts", f"{P}/aux-node/src/panes*.test.ts", LEARN],
  accept=f"{F} --filter @trellis/aux-node --filter @trellis/mission --filter @trellis/browser-ext test && echo accept-ok",
  steps=["Why (effibit01 v1.0.4 aux log, 4 Dec 20:56-21:06): 'browser extension: the link to Trellis on this machine is down (frame: "
         "read EPIPE)' then '... is back' about every 30 s to 5 min while one add-on tab is attached (God's Eye View, frames streaming), "
         "and earlier 'overlay: read EPIPE'. D86 made the errors plain and the link recover, but the drops themselves remain and they cut "
         "the live picture (D92). " + ROW.format(ids="D98") + " Find code with Trail: trail ask 'browser extension frame EPIPE link down', "
         "trail callers wireBrowserExt, trail skeleton aux-node/src/browser_ext.ts.",
         "Find the cause (which side closes the pipe/socket and why: write after close, back-pressure on large frames, a timeout, a "
         "keep-alive gap, the side panel or service worker being suspended by the browser) with a test that reproduces it, then fix it so "
         "a steady attached tab streams for 30 minutes with no link drop. Keep the plain recovery for real drops.",
         "Tests first (reproduce the drop, then prove it gone). Unit tests in a subagent, one at a time under nice -n 19."],
  test="an attached tab streaming frames for a long simulated run has no link drop; real drops still recover plainly",
  out="page buttons; any change on effibit01 or ryzen."),
 dict(key="ovpoll", who="t3-agy", pts=2, after=[],
  title="D99 (Kheira v1.0.4): the overlord page asks Kheira for updates at most 3 times a second (was 3.7)",
  owns=[f"{P}/mission/static/**", f"{P}/mission/src/ui/**", LEARN],
  accept=f"{F} --filter @trellis/mission test && echo accept-ok",
  steps=["Why (v1.0.4 test A2 on the overlord Operation page, 3 min, effibit01 tab attached): 3.71 requests/s, limit 3 (the minion page "
         "is 1.6 after D86). " + ROW.format(ids="D99") + " Find code with Trail: trail ask 'operate page poll interval', trail ask "
         "'setInterval fetch mission api', trail skeleton mission/static/operate.mjs.",
         "List every repeating request of the overlord Operation page (static/*.mjs) with its interval; merge duplicates (the same URL "
         "polled by two panels), slow the ones that do not need sub-second updates, and pause polling while the page is hidden, so the "
         "page stays under 2.5 requests/s with one minion and one attached tab, without making approvals or chat slower to show.",
         "Test: a static test that counts the page's timers/requests per second with fake timers. Unit tests in a subagent, one at a "
         "time under nice -n 19. Screenshot not needed (no visible change)."],
  test="the overlord Operation page makes at most 2.5 requests/s with one minion and one attached tab; hidden page polls nothing",
  out="any change on effibit01 or ryzen; visible layout changes."),
 dict(key="extupdate", who="t3-agy", pts=2, after=["ovpoll"],
  title="D100 (Kheira v1.0.4): an out-of-date Edge add-on is named plainly with how to update it, on the page and in chat",
  owns=[f"{P}/mission/src/browserext/**", f"{P}/mission/static/**", f"{P}/mission/src/minionui/**", f"{P}/mission/src/assist/**", LEARN],
  accept=f"{F} --filter @trellis/mission test && echo accept-ok",
  steps=["Why (4 Dec): after installing Kheira 1.0.4 on effibit01 the owner's Edge kept running add-on 1.0.3 (loaded unpacked from the "
         "Downloads folder), so the D84 fix inside the add-on did not apply and the owner saw the old bug; nothing told him. The node "
         "knows the add-on's version (browser/status ext_version) and its own (CURRENT_EXT_VERSION). " + ROW.format(ids="D100") +
         " Find code with Trail: trail ask 'CURRENT_EXT_VERSION ext_version mismatch', trail skeleton mission/src/browserext/service.ts.",
         "When a connected add-on's version differs from Kheira's: the minion page and the overlord show one plain line ('Your Edge "
         "add-on is 1.0.3, Kheira is 1.0.4: open Edge's extensions page and press Reload on the Kheira add-on, or get the new one here') "
         "with a link to download the matching add-on zip from the node; the agent answers the same when asked about the add-on or when "
         "an add-on action fails; the side panel shows it too if it is within owns (otherwise state that in the learning).",
         "Tests first: mismatch shows the line and link; match shows nothing. Unit tests in a subagent, one at a time under nice -n 19. "
         "One screenshot of the line on the minion page under docs/ux/v104/."],
  test="a connected add-on with another version is named plainly with how to update on the page and in chat; same version shows nothing",
  out="any change on effibit01 or ryzen; automatic install into the owner's browser."),
 dict(key="newchat", who="t3-claude", pts=2, after=["extupdate"],
  title="D101 (Kheira v1.0.4): New chat really starts empty on the minion page and in the add-on; old messages never come back",
  owns=[f"{P}/aux-node/src/wire_ui_minion.ts", f"{P}/aux-node/src/wire_ui_minion*.test.ts", f"{P}/aux-node/src/minion_pages.ts",
        f"{P}/aux-node/src/minion_pages*.test.ts", f"{P}/mission/src/minionui/**", f"{P}/mission/src/browserext/**",
        f"{P}/mission/src/assist/approvals.ts", f"{P}/mission/src/assist/approvals*.test.ts", f"{P}/mission/static/assist-panel.mjs",
        f"{P}/mission/static/assist-panel*.test.mjs", f"{P}/browser-ext/src/**", f"{P}/browser-ext/test/**", LEARN],
  accept=f"{F} --filter @trellis/aux-node --filter @trellis/mission --filter @trellis/browser-ext test && echo accept-ok",
  steps=["Why (Cheng 4 Dec, effibit01 v1.0.4): 'every time i click on new chat, it clear, refresh and back with the old chat display "
         "again for the browser extension and the minion chat'. Leads to check: the minion page New chat calls POST /mission/api/assist/new "
         "-> createMinionChat.reset() clears its log, but history() also merges deps.approvals.messages() and GET /mission/api/assist adds "
         "nodeRunApprovals, which are not cleared or filtered by session; the add-on side panel sends session_id on GET /mission/api/assist "
         "(fetchAssistView) but the minion chat history ignores it, and the side panel New chat may never call /assist/new; the page and the "
         "add-on share one log, so one window's poll brings back the other's messages. " + ROW.format(ids="D101") + " Find code with "
         "Trail: trail ask 'New chat assist new reset session', trail callers createMinionChat, trail skeleton browser-ext/src/sidepanel.ts.",
         "Fix: New chat (page or add-on) starts a new session on the node; GET /mission/api/assist returns only that session's messages "
         "(plus approvals still pending, which stay visible); the other window's next poll shows the new empty chat too (one chat per "
         "machine page), or keeps its own session if it has one; nothing from before New chat comes back after any number of polls.",
         "Tests first through the real routes: messages, New chat, 3 polls -> empty (only the start line); same from the add-on path; an "
         "old answered approval does not come back; a pending one stays. Unit tests in a subagent, one at a time under nice -n 19."],
  test="after New chat on the minion page or in the add-on, polls return only the new session's messages; old ones never come back",
  out="page buttons; any change on effibit01 or ryzen."),
 dict(key="r112plan", who="t3-claude", pts=3, after=[],
  title="R112a (Kheira v1.0.4): the planner works back from the objective's result into steps, each with a done-when check",
  owns=[f"{P}/mission/src/plan/**", LEARN],
  accept=f"{F} --filter @trellis/mission test && echo accept-ok",
  steps=["R112 (Cheng 4 Dec, design agreed in chat, all in CHANGELOG R112): an objective becomes steps through the apps. Example: 'track any aircraft leaving Changi airport using God's Eye View for 10 mins' -> 1) go to Changi Airport (done when the map's place readout shows Changi), 2) turn on Live Flights (done when the switch says ON and aircraft show), 3) find one aircraft leaving Changi (moving away, climbing; done when one is selected and its details show), 4) follow it for 10 minutes checking every 30 s, 5) report. Owner choices: approve the plan once, then look-and-click steps run without asking; a timed watch reports in chat at every check (~30 s); a step whose goal cannot be confirmed after another try pauses the mission and asks the owner; skills get blanks automatically from typed values. Never hard-code any app (God's Eye View is only a test app); the planner learns app abilities from the app's skills and feature list. " + ROW.format(ids="R112") + " Read the D94-D97 learnings (skills as goals, direct way, test on save, self-repair) first.",
         "Find code with Trail: trail skeleton mission/src/plan/turn.ts (planMission, planningPrompt, parsePlanReply, PlanStep), trail ask 'plan step criterion'.",
         "Extend PlanStep with: goal (plain words), done_when (what the page must show, read from page structure), kind ('once' | 'watch'), for watch steps every_s (default 30) and for_min, and way_hint (a working skill name + its inputs if one fits, else 'direct' or 'agent'). The planning prompt gives the planner, per app on the target machine, its working skills (name, inputs, goal) and its feature list, and asks it to work backwards from the result (what must be true on the page before the last step can happen, and so on) and to put the objective's place, target, duration and wanted result into the steps. parsePlanReply validates the new fields (old plans without them still parse: kind once, done_when from the instruction). The Changi example plans into the 5 steps above with a fake app card.",
         "Tests first; run the unit tests in a subagent, one at a time under nice -n 19 (never in parallel)."],
  test='the Changi objective plans into ordered steps with goal, done_when, kind (watch with every_s 30 and for_min 10) and way_hint; old plans still parse',
  out="any change on effibit01 or ryzen; anything app specific; page buttons where chat can do it."),
 dict(key="r112params", who="t3-agy", pts=3, after=['skillrepair'],
  title="R112b (Kheira v1.0.4): skills get blanks from typed values (Go to [place], Follow flight [callsign]); runs fill them",
  owns=[f"{P}/mission/src/learn/**", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/tools/src/learn*.ts", f"{P}/tools/src/run_skill*.ts", f"{P}/tools/src/app_learn*.ts", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/tools test && echo accept-ok",
  steps=["R112 (Cheng 4 Dec, design agreed in chat, all in CHANGELOG R112): an objective becomes steps through the apps. Example: 'track any aircraft leaving Changi airport using God's Eye View for 10 mins' -> 1) go to Changi Airport (done when the map's place readout shows Changi), 2) turn on Live Flights (done when the switch says ON and aircraft show), 3) find one aircraft leaving Changi (moving away, climbing; done when one is selected and its details show), 4) follow it for 10 minutes checking every 30 s, 5) report. Owner choices: approve the plan once, then look-and-click steps run without asking; a timed watch reports in chat at every check (~30 s); a step whose goal cannot be confirmed after another try pauses the mission and asks the owner; skills get blanks automatically from typed values. Never hard-code any app (God's Eye View is only a test app); the planner learns app abilities from the app's skills and feature list. " + ROW.format(ids="R112") + " Read the D94-D97 learnings (skills as goals, direct way, test on save, self-repair) first.",
         "Find code with Trail: trail ask 'learned skill type step value', trail callers runLearned, trail skeleton mission/src/learn/replay.ts.",
         "When a skill records a typed value (a type step's text, or a value that appears in the address) that is a place, name, code or number (not a password, never a secret), save it as an input with a plain name (place, callsign, query) and the recorded value as its example; the skill's title gets the blank ('Go to [place]'). Running a skill takes inputs by name (POST /mission/api/learn/run {inputs}, run_skill tool inputs); a missing input uses the example and says so. Existing skills get their blanks the first time they are loaded (no re-record). The learn list and the planner's app card show inputs.",
         "Tests first; run the unit tests in a subagent, one at a time under nice -n 19 (never in parallel)."],
  test="a recorded search for 'Changi' becomes 'Go to [place]' with input place; running it with place=Tokyo types Tokyo; a password is never an input",
  out="any change on effibit01 or ryzen; anything app specific; page buttons where chat can do it."),
 dict(key="r112approve", who="t3-agy", pts=2, after=['r112plan'],
  title="R112c (Kheira v1.0.4): the owner approves a plan once in chat; then look-and-click steps run without asking",
  owns=[f"{P}/mission/src/plan/**", f"{P}/mission/src/assist/**", f"{P}/mission/static/assist-panel.mjs", f"{P}/mission/static/assist-panel*.test.mjs", f"{P}/mission/src/runner/**", LEARN],
  accept=f"{F} --filter @trellis/mission test && echo accept-ok",
  steps=["R112 (Cheng 4 Dec, design agreed in chat, all in CHANGELOG R112): an objective becomes steps through the apps. Example: 'track any aircraft leaving Changi airport using God's Eye View for 10 mins' -> 1) go to Changi Airport (done when the map's place readout shows Changi), 2) turn on Live Flights (done when the switch says ON and aircraft show), 3) find one aircraft leaving Changi (moving away, climbing; done when one is selected and its details show), 4) follow it for 10 minutes checking every 30 s, 5) report. Owner choices: approve the plan once, then look-and-click steps run without asking; a timed watch reports in chat at every check (~30 s); a step whose goal cannot be confirmed after another try pauses the mission and asks the owner; skills get blanks automatically from typed values. Never hard-code any app (God's Eye View is only a test app); the planner learns app abilities from the app's skills and feature list. " + ROW.format(ids="R112") + " Read the D94-D97 learnings (skills as goals, direct way, test on save, self-repair) first.",
         "Find code with Trail: trail ask 'plan approval mission start', trail ask 'D48 mission mode approval', trail skeleton mission/src/runner/run.ts.",
         "After planning, the overlord's Agent Chat shows the plan as one message in plain words (numbered steps, each with its done-when, which machine and app, and how long a watch runs) with Approve / Change / Cancel (an approval message, like R80; no new page button). On Approve the mission runs; its steps that only look, click, type into non-password fields, navigate or scroll run without asking (the D48 mission approval covers them); steps that save, send, delete, buy or upload still ask. Change takes the owner's words and re-plans.",
         "Tests first; run the unit tests in a subagent, one at a time under nice -n 19 (never in parallel)."],
  test='a planned mission shows one plain approval message; Approve starts it and look-and-click steps run without asking; a saving step still asks',
  out="any change on effibit01 or ryzen; anything app specific; page buttons where chat can do it."),
 dict(key="r112run", who="t3-claude", pts=3, after=['r112approve', 'r112params'],
  title="R112d (Kheira v1.0.4): a minion runs each step the best way and confirms its done-when; unconfirmed pauses and asks",
  owns=[f"{P}/mission/src/runner/**", f"{P}/mission/src/plan/**", f"{P}/mission/src/learn/**", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/aux-node/src/missions.ts", f"{P}/aux-node/src/missions*.test.ts", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node test && echo accept-ok",
  steps=["R112 (Cheng 4 Dec, design agreed in chat, all in CHANGELOG R112): an objective becomes steps through the apps. Example: 'track any aircraft leaving Changi airport using God's Eye View for 10 mins' -> 1) go to Changi Airport (done when the map's place readout shows Changi), 2) turn on Live Flights (done when the switch says ON and aircraft show), 3) find one aircraft leaving Changi (moving away, climbing; done when one is selected and its details show), 4) follow it for 10 minutes checking every 30 s, 5) report. Owner choices: approve the plan once, then look-and-click steps run without asking; a timed watch reports in chat at every check (~30 s); a step whose goal cannot be confirmed after another try pauses the mission and asks the owner; skills get blanks automatically from typed values. Never hard-code any app (God's Eye View is only a test app); the planner learns app abilities from the app's skills and feature list. " + ROW.format(ids="R112") + " Read the D94-D97 learnings (skills as goals, direct way, test on save, self-repair) first.",
         "Find code with Trail: trail skeleton mission/src/runner/run.ts (Run, chatBodyOf, watch), trail ask 'runner step agent turn pane'.",
         "For a once step the minion tries, in order: the way_hint skill with its inputs (replay with goal check, D94-D97), the skill's or app's direct way, then the machine's agent on the page (pane_snapshot / pane_act) with the step's goal and done_when; after each try it checks done_when from page structure. Confirmed -> next step. Not confirmed after the agent's try -> the mission pauses (state paused) and the owner gets one chat message: which step, what the page shows, Retry / Skip / Stop; nothing else runs meanwhile. Each step's result (way used, confirmed or not, short page evidence) is kept for the report.",
         "Tests first; run the unit tests in a subagent, one at a time under nice -n 19 (never in parallel)."],
  test='a once step uses its skill and confirms; a failing skill falls back to the agent; unconfirmed after the agent pauses the mission with one plain question',
  out="any change on effibit01 or ryzen; anything app specific; page buttons where chat can do it."),
 dict(key="r112watch", who="t3-claude", pts=3, after=['r112run'],
  title="R112e (Kheira v1.0.4): a timed watch step checks every 30 s for its time, keeps its target, reports each check in chat",
  owns=[f"{P}/mission/src/runner/**", f"{P}/mission/src/plan/**", f"{P}/aux-node/src/missions.ts", f"{P}/aux-node/src/missions*.test.ts", f"{P}/aux-node/src/wire_ui_minion.ts", f"{P}/aux-node/src/wire_ui_minion*.test.ts", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node test && echo accept-ok",
  steps=["R112 (Cheng 4 Dec, design agreed in chat, all in CHANGELOG R112): an objective becomes steps through the apps. Example: 'track any aircraft leaving Changi airport using God's Eye View for 10 mins' -> 1) go to Changi Airport (done when the map's place readout shows Changi), 2) turn on Live Flights (done when the switch says ON and aircraft show), 3) find one aircraft leaving Changi (moving away, climbing; done when one is selected and its details show), 4) follow it for 10 minutes checking every 30 s, 5) report. Owner choices: approve the plan once, then look-and-click steps run without asking; a timed watch reports in chat at every check (~30 s); a step whose goal cannot be confirmed after another try pauses the mission and asks the owner; skills get blanks automatically from typed values. Never hard-code any app (God's Eye View is only a test app); the planner learns app abilities from the app's skills and feature list. " + ROW.format(ids="R112") + " Read the D94-D97 learnings (skills as goals, direct way, test on save, self-repair) first.",
         "Find code with Trail: trail ask 'R50 watch job every minutes', trail skeleton mission/src/runner/run.ts.",
         "A watch step (every_s, for_min) runs on the minion: at each check the agent reads the page for the step's target (e.g. the selected flight's details), keeps the same target while it is there, picks a new one that fits the goal when it is lost and says so, and posts one short line in the mission's Agent Chat on the overlord at every check (time, target, what changed; owner choice: every check). It stops at for_min (or on the owner's Stop), never later; a check that cannot read the page twice in a row pauses and asks (R112d). Each check's line and a small picture at the start, on each target change and at the end are kept for the report.",
         "Tests first; run the unit tests in a subagent, one at a time under nice -n 19 (never in parallel)."],
  test='a 10-minute watch with a fake page posts a line every 30 s, keeps its target, switches and says so when lost, stops at 10 minutes',
  out="any change on effibit01 or ryzen; anything app specific; page buttons where chat can do it."),
 dict(key="r112report", who="t3-agy", pts=2, after=['r112watch'],
  title="R112f (Kheira v1.0.4): an ended mission gets one plain report: steps, ways used, targets, times, pictures",
  owns=[f"{P}/mission/src/runner/**", f"{P}/mission/src/plan/**", f"{P}/mission/src/kanban/**", f"{P}/mission/static/**", f"{P}/aux-node/src/missions.ts", f"{P}/aux-node/src/missions*.test.ts", f"docs/ux/v104/**", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node test && echo accept-ok",
  steps=["R112 (Cheng 4 Dec, design agreed in chat, all in CHANGELOG R112): an objective becomes steps through the apps. Example: 'track any aircraft leaving Changi airport using God's Eye View for 10 mins' -> 1) go to Changi Airport (done when the map's place readout shows Changi), 2) turn on Live Flights (done when the switch says ON and aircraft show), 3) find one aircraft leaving Changi (moving away, climbing; done when one is selected and its details show), 4) follow it for 10 minutes checking every 30 s, 5) report. Owner choices: approve the plan once, then look-and-click steps run without asking; a timed watch reports in chat at every check (~30 s); a step whose goal cannot be confirmed after another try pauses the mission and asks the owner; skills get blanks automatically from typed values. Never hard-code any app (God's Eye View is only a test app); the planner learns app abilities from the app's skills and feature list. " + ROW.format(ids="R112") + " Read the D94-D97 learnings (skills as goals, direct way, test on save, self-repair) first.",
         "Find code with Trail: trail ask 'mission end goal judge report', trail ask 'GoalJudge'.",
         "When a mission ends (done, stopped or failed), the overlord posts one report in its Agent Chat and keeps it on the mission's board card: the objective, each step with the way used and whether it was confirmed, for watch steps the targets followed with from/to times and what changed, the start/end pictures, and whether the objective was met in plain words. One screenshot of a report under docs/ux/v104/.",
         "Tests first; run the unit tests in a subagent, one at a time under nice -n 19 (never in parallel)."],
  test='an ended mission gets one plain report in chat and on its card with steps, ways, targets with times and pictures',
  out="any change on effibit01 or ryzen; anything app specific; page buttons where chat can do it."),
 dict(key="skillcheck", who="t3-claude", pts=3, after=["skillrepair"],
  title="D102 (Kheira v1.0.4): a skill check-up the agent runs when asked: old skills tested, duplicates merged, refiled",
  owns=[f"{P}/mission/src/learn/**", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/tools/src/learn*.ts",
        f"{P}/tools/src/app_learn*.ts", f"{P}/tools/src/skill*.ts", f"{P}/mission/src/assist/**", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/tools test && echo accept-ok",
  steps=["Why (Cheng 4 Dec: 'What happened to the old skills?'): effibit01 has 24 learned skills from before D94-D97: none was ever "
         "test-run, several are duplicates ('Search and fly to a place' / 'Search for a place and fly to it', two 'Draw shapes and pins', "
         "two visual-preset skills, two 'Search what is in view'), and 3 are filed under '127.0.0.1:42003' instead of the app name. D94/D95/"
         "R112b upgrade old skills when loaded (goal, blanks) but D96 test-runs only newly saved skills. Kheira design rule: the agent does "
         "maintenance when the owner asks, no page button. " + ROW.format(ids="D102") + " Read the D94-D97 learnings first. Find code "
         "with Trail: trail ask 'learned skills list app_name', trail callers testRunSkill (D96), trail ask 'skill status working'.",
         "Give the agent a skill check-up tool (and a starter skill text so 'check my skills' / 'tidy my skills' uses it): for one app or "
         "all, (1) refile skills whose app name is a bare address under the app's name when that address belongs to a known app; "
         "(2) find duplicates (same app, same goal or near-same steps) and merge them into one, keeping the working one and the other's "
         "name as an alias; (3) test-run every safe old skill once with the D96 rules (never run ones that save, send, delete, buy, upload or "
         "type passwords) and mark working / not working yet with the reason, repairing through D97 when the agent finishes the goal; "
         "(4) answer with one plain summary (kept, merged, refiled, working, not working yet with why, not tested because unsafe). It needs "
         "the app open in a pane; if not, it says which app to open. Nothing is deleted without the owner's yes in chat.",
         "Tests first with fake skills: a bare-address skill is refiled; two duplicates merge with an alias; safe skills get a test run and a "
         "status; unsafe ones are not run; the summary lists them. Unit tests in a subagent, one at a time under nice -n 19."],
  test="'check my skills' refiles bare-address skills, merges duplicates with an alias, test-runs safe old skills and marks them, and answers one plain summary",
  out="page buttons; deleting skills without the owner's yes; any change on effibit01 or ryzen; anything app specific."),
 dict(key="seed", who="t3-claude", pts=5, after=['skillcheck', 'r112params'],
  title="R114 (Kheira v1.0.6): before exploring, read the shipped app (scripts, address keys, tool lists) into a seed list",
  owns=[f"{P}/mission/src/learn/**", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/tools/src/learn*.ts", f"{P}/tools/src/app_learn*.ts", f"{P}/mission/src/assist/explore_chat.ts", f"{P}/mission/src/assist/explore_chat*.test.ts", f"{P}/browser-ext/src/**", f"{P}/browser-ext/test/**", f"{P}/pane/src/**", f"{P}/aux-node/src/browser_ext.ts", f"{P}/aux-node/src/browser_ext*.test.ts", f"{P}/skills/starter/explore-an-app/**", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/tools --filter @trellis/browser-ext --filter @trellis/pane test && echo accept-ok",
  steps=["Why: Cheng 5 Dec: Kheira must build skills with objectives for ANY app without its source code, using watch/learn, UI exploring, reverse-API learning and reverse engineering of the shipped app. The God's Eye View source was used only as an answer key: Kheira's 24 explored skills covered 15 of the app's 44 abilities, 9 were duplicates, none had a read operation. Read /home/ngom/fleet-workspaces/trellis-harness/docs/68-skill-building-method-improvements.md (this card is item 1) and doc 67. Never name or hard-code God's Eye View or any app in Kheira code; test with small fake apps. " + ROW.format(ids="R114") + " Find code with Trail: trail skeleton mission/src/learn, trail ask 'explore session feature list sweep', trail ask 'apilearn capture ops'.",
         'Read-only reverse-engineering pass on the app in the pane: page script text (loaded JS), address query/hash keys the app reads and writes, global objects and saved-state names (localStorage keys), routes in network calls seen so far, and any agent tool list the app offers (an MCP endpoint answering tools/list on the same origin, an OpenAPI document, or a function list with name + description in the bundle). Output a feature seed list: candidate abilities, each with plain-words name, evidence (tool name, key, route, label) and kind (read/change). Stored with the app; shown to the owner on request in chat. Bounded: size and time limits, same-origin only, no secrets kept.',
         "Tests first with small fake apps; unit tests in a subagent, one at a time under nice -n 19 (never in parallel)."],
  test='a fake app with an address key, a hidden tool list and a JS-only action yields a seed list naming all three with evidence; nothing is changed in the app',
  out="any change on effibit01 or ryzen; anything app specific; page buttons where chat can do it; writes to an app without owner approval."),
 dict(key="objexplore", who="t3-claude", pts=5, after=['seed'],
  title="R115 (Kheira v1.0.6): exploring works down the seed list: one objective + done-check per skill",
  owns=[f"{P}/mission/src/learn/**", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/tools/src/learn*.ts", f"{P}/tools/src/app_learn*.ts", f"{P}/mission/src/assist/explore_chat.ts", f"{P}/mission/src/assist/explore_chat*.test.ts", f"{P}/browser-ext/src/**", f"{P}/browser-ext/test/**", f"{P}/pane/src/**", f"{P}/aux-node/src/browser_ext.ts", f"{P}/aux-node/src/browser_ext*.test.ts", f"{P}/skills/starter/explore-an-app/**", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/tools --filter @trellis/browser-ext --filter @trellis/pane test && echo accept-ok",
  steps=["Why: Cheng 5 Dec: Kheira must build skills with objectives for ANY app without its source code, using watch/learn, UI exploring, reverse-API learning and reverse engineering of the shipped app. The God's Eye View source was used only as an answer key: Kheira's 24 explored skills covered 15 of the app's 44 abilities, 9 were duplicates, none had a read operation. Read /home/ngom/fleet-workspaces/trellis-harness/docs/68-skill-building-method-improvements.md (this card is item 2) and doc 67. Never name or hard-code God's Eye View or any app in Kheira code; test with small fake apps. " + ROW.format(ids="R115") + " Find code with Trail: trail skeleton mission/src/learn, trail ask 'explore session feature list sweep', trail ask 'apilearn capture ops'.",
         'Exploring takes the seed list (R114) plus visible features; for each: write the objective in plain words and a done-check, try to reach it (best way first: tool > address > clicks), save one skill per objective. Done-checks may be: an address value, a label or text that appears, a switch state, or data returned by a read (not only ON/OFF). The D96 test run uses this check. Before saving, compare with saved skills (same app, same objective) and update instead of adding (doc 68 item 7); refuse vague titles.',
         "Tests first with small fake apps; unit tests in a subagent, one at a time under nice -n 19 (never in parallel)."],
  test='exploring a fake app saves one skill per seed objective with a non-switch done-check that the test run confirms; a repeat objective updates the old skill',
  out="any change on effibit01 or ryzen; anything app specific; page buttons where chat can do it; writes to an app without owner approval."),
 dict(key="apptools", who="t3-claude", pts=5, after=['objexplore'],
  title="R116 (Kheira v1.0.6): an app's own agent tools become a skill's first way; reads free, changes ask",
  owns=[f"{P}/mission/src/learn/**", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/tools/src/learn*.ts", f"{P}/tools/src/app_learn*.ts", f"{P}/mission/src/assist/explore_chat.ts", f"{P}/mission/src/assist/explore_chat*.test.ts", f"{P}/browser-ext/src/**", f"{P}/browser-ext/test/**", f"{P}/pane/src/**", f"{P}/aux-node/src/browser_ext.ts", f"{P}/aux-node/src/browser_ext*.test.ts", f"{P}/skills/starter/explore-an-app/**", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/tools --filter @trellis/browser-ext --filter @trellis/pane test && echo accept-ok",
  steps=["Why: Cheng 5 Dec: Kheira must build skills with objectives for ANY app without its source code, using watch/learn, UI exploring, reverse-API learning and reverse engineering of the shipped app. The God's Eye View source was used only as an answer key: Kheira's 24 explored skills covered 15 of the app's 44 abilities, 9 were duplicates, none had a read operation. Read /home/ngom/fleet-workspaces/trellis-harness/docs/68-skill-building-method-improvements.md (this card is item 3) and doc 67. Never name or hard-code God's Eye View or any app in Kheira code; test with small fake apps. " + ROW.format(ids="R116") + " Find code with Trail: trail skeleton mission/src/learn, trail ask 'explore session feature list sweep', trail ask 'apilearn capture ops'.",
         "When the seed pass finds an app tool channel (same-origin MCP tools/list + tools/call, an in-page action registry, or a documented API), test read-only calls during exploring and save them as the skill's first way (tool > address > clicks), each step marked read or change. A change-type call asks the owner like any write. Show plainly which skills use app tools. Safety: same origin only, no credentials sent, timeouts, results trimmed.",
         "Tests first with small fake apps; unit tests in a subagent, one at a time under nice -n 19 (never in parallel)."],
  test="a fake app with a same-origin tools/list: a read tool becomes a skill's first way and runs without asking; a change tool asks first",
  out="any change on effibit01 or ryzen; anything app specific; page buttons where chat can do it; writes to an app without owner approval."),
 dict(key="readops", who="t3-agy", pts=3, after=['apptools'],
  title="R117 (Kheira v1.0.6): reads captured while exploring become kept read operations",
  owns=[f"{P}/mission/src/learn/**", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/tools/src/learn*.ts", f"{P}/tools/src/app_learn*.ts", f"{P}/mission/src/assist/explore_chat.ts", f"{P}/mission/src/assist/explore_chat*.test.ts", f"{P}/browser-ext/src/**", f"{P}/browser-ext/test/**", f"{P}/pane/src/**", f"{P}/aux-node/src/browser_ext.ts", f"{P}/aux-node/src/browser_ext*.test.ts", f"{P}/skills/starter/explore-an-app/**", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/tools --filter @trellis/browser-ext --filter @trellis/pane test && echo accept-ok",
  steps=["Why: Cheng 5 Dec: Kheira must build skills with objectives for ANY app without its source code, using watch/learn, UI exploring, reverse-API learning and reverse engineering of the shipped app. The God's Eye View source was used only as an answer key: Kheira's 24 explored skills covered 15 of the app's 44 abilities, 9 were duplicates, none had a read operation. Read /home/ngom/fleet-workspaces/trellis-harness/docs/68-skill-building-method-improvements.md (this card is item 4) and doc 67. Never name or hard-code God's Eye View or any app in Kheira code; test with small fake apps. " + ROW.format(ids="R117") + " Find code with Trail: trail skeleton mission/src/learn, trail ask 'explore session feature list sweep', trail ask 'apilearn capture ops'.",
         'Today exploring captures data calls but no skill keeps a read operation. Trim large answers (keep a sample + the field list) instead of dropping them; one owner approval per named public outside source (a feed host the app calls); link timer-driven calls to the control that turned them on; offer the ops review in the explore closing message. Tested reads become skill read ops usable by plans and watches.',
         "Tests first with small fake apps; unit tests in a subagent, one at a time under nice -n 19 (never in parallel)."],
  test='exploring a fake app whose layer polls a big outside feed keeps one trimmed read op linked to the layer switch, after one approval for that host',
  out="any change on effibit01 or ryzen; anything app specific; page buttons where chat can do it; writes to an app without owner approval."),
 dict(key="addrvocab", who="t3-agy", pts=3, after=['readops'],
  title="R118 (Kheira v1.0.6): learn an app's address vocabulary: keys, value meanings, several keys at once",
  owns=[f"{P}/mission/src/learn/**", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/tools/src/learn*.ts", f"{P}/tools/src/app_learn*.ts", f"{P}/mission/src/assist/explore_chat.ts", f"{P}/mission/src/assist/explore_chat*.test.ts", f"{P}/browser-ext/src/**", f"{P}/browser-ext/test/**", f"{P}/pane/src/**", f"{P}/aux-node/src/browser_ext.ts", f"{P}/aux-node/src/browser_ext*.test.ts", f"{P}/skills/starter/explore-an-app/**", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/tools --filter @trellis/browser-ext --filter @trellis/pane test && echo accept-ok",
  steps=["Why: Cheng 5 Dec: Kheira must build skills with objectives for ANY app without its source code, using watch/learn, UI exploring, reverse-API learning and reverse engineering of the shipped app. The God's Eye View source was used only as an answer key: Kheira's 24 explored skills covered 15 of the app's 44 abilities, 9 were duplicates, none had a read operation. Read /home/ngom/fleet-workspaces/trellis-harness/docs/68-skill-building-method-improvements.md (this card is item 5) and doc 67. Never name or hard-code God's Eye View or any app in Kheira code; test with small fake apps. " + ROW.format(ids="R118") + " Find code with Trail: trail skeleton mission/src/learn, trail ask 'explore session feature list sweep', trail ask 'apilearn capture ops'.",
         "Extend D95's direct way: learn which address keys the app uses and what each value means (toggle one control, diff, name the value); allow 2-3 keys to change together; ignore keys that drift (camera position, time); store the vocabulary with the app so a plan can set a value never shown in exploring (e.g. a layer letter seen in the seed list).",
         "Tests first with small fake apps; unit tests in a subagent, one at a time under nice -n 19 (never in parallel)."],
  test='a fake app: toggling two controls learns two keys with named values; a skill sets both at once; drifting keys are ignored',
  out="any change on effibit01 or ryzen; anything app specific; page buttons where chat can do it; writes to an app without owner approval."),
 dict(key="selectx", who="t3-claude", pts=3, after=['addrvocab'],
  title="R119 (Kheira v1.0.6): explore past a selection: open item cards from the app's lists, explore their buttons",
  owns=[f"{P}/mission/src/learn/**", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/tools/src/learn*.ts", f"{P}/tools/src/app_learn*.ts", f"{P}/mission/src/assist/explore_chat.ts", f"{P}/mission/src/assist/explore_chat*.test.ts", f"{P}/browser-ext/src/**", f"{P}/browser-ext/test/**", f"{P}/pane/src/**", f"{P}/aux-node/src/browser_ext.ts", f"{P}/aux-node/src/browser_ext*.test.ts", f"{P}/skills/starter/explore-an-app/**", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/tools --filter @trellis/browser-ext --filter @trellis/pane test && echo accept-ok",
  steps=["Why: Cheng 5 Dec: Kheira must build skills with objectives for ANY app without its source code, using watch/learn, UI exploring, reverse-API learning and reverse engineering of the shipped app. The God's Eye View source was used only as an answer key: Kheira's 24 explored skills covered 15 of the app's 44 abilities, 9 were duplicates, none had a read operation. Read /home/ngom/fleet-workspaces/trellis-harness/docs/68-skill-building-method-improvements.md (this card is item 6) and doc 67. Never name or hard-code God's Eye View or any app in Kheira code; test with small fake apps. " + ROW.format(ids="R119") + " Find code with Trail: trail skeleton mission/src/learn, trail ask 'explore session feature list sweep', trail ask 'apilearn capture ops'.",
         "Many buttons (follow, details) only appear on a selected item's card, and items drawn on a canvas have no names to click. Exploring opens item cards by picking from the app's own lists (search results, 'items in view' lists) or by asking the page what is under a point (when the page offers it), then explores the card's buttons and saves skills with an [item] blank.",
         "Tests first with small fake apps; unit tests in a subagent, one at a time under nice -n 19 (never in parallel)."],
  test="a fake app whose Follow button only shows on a selected list item: exploring opens the item and saves 'Follow [item]'",
  out="any change on effibit01 or ryzen; anything app specific; page buttons where chat can do it; writes to an app without owner approval."),
 dict(key="risk", who="t3-agy", pts=2, after=['selectx'],
  title="R120 (Kheira v1.0.6): the explore safety guard judges verb + object ('reset the view' is safe)",
  owns=[f"{P}/mission/src/learn/**", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/tools/src/learn*.ts", f"{P}/tools/src/app_learn*.ts", f"{P}/mission/src/assist/explore_chat.ts", f"{P}/mission/src/assist/explore_chat*.test.ts", f"{P}/browser-ext/src/**", f"{P}/browser-ext/test/**", f"{P}/pane/src/**", f"{P}/aux-node/src/browser_ext.ts", f"{P}/aux-node/src/browser_ext*.test.ts", f"{P}/skills/starter/explore-an-app/**", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/tools --filter @trellis/browser-ext --filter @trellis/pane test && echo accept-ok",
  steps=["Why: Cheng 5 Dec: Kheira must build skills with objectives for ANY app without its source code, using watch/learn, UI exploring, reverse-API learning and reverse engineering of the shipped app. The God's Eye View source was used only as an answer key: Kheira's 24 explored skills covered 15 of the app's 44 abilities, 9 were duplicates, none had a read operation. Read /home/ngom/fleet-workspaces/trellis-harness/docs/68-skill-building-method-improvements.md (this card is item 8) and doc 67. Never name or hard-code God's Eye View or any app in Kheira code; test with small fake apps. " + ROW.format(ids="R120") + " Find code with Trail: trail skeleton mission/src/learn, trail ask 'explore session feature list sweep', trail ask 'apilearn capture ops'.",
         "The explore guard refused a camera 'reset' button because of the word. Judge verb + object: view/filter/zoom/layer resets and clears are safe; account, data, file, order, payment, message deletes/resets/sends stay refused. Unknown objects stay refused. Same rule for the D96 test-run safety list.",
         "Tests first with small fake apps; unit tests in a subagent, one at a time under nice -n 19 (never in parallel)."],
  test="'Reset view' and 'Clear filter' are explored; 'Reset account', 'Delete file', 'Send message' are refused",
  out="any change on effibit01 or ryzen; anything app specific; page buttons where chat can do it; writes to an app without owner approval."),
 dict(key="coverage", who="t3-agy", pts=2, after=['risk'],
  title="R121 (Kheira v1.0.6): exploring ends with a coverage report: covered, failed with why, not reached",
  owns=[f"{P}/mission/src/learn/**", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/tools/src/learn*.ts", f"{P}/tools/src/app_learn*.ts", f"{P}/mission/src/assist/explore_chat.ts", f"{P}/mission/src/assist/explore_chat*.test.ts", f"{P}/browser-ext/src/**", f"{P}/browser-ext/test/**", f"{P}/pane/src/**", f"{P}/aux-node/src/browser_ext.ts", f"{P}/aux-node/src/browser_ext*.test.ts", f"{P}/skills/starter/explore-an-app/**", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/tools --filter @trellis/browser-ext --filter @trellis/pane test && echo accept-ok",
  steps=["Why: Cheng 5 Dec: Kheira must build skills with objectives for ANY app without its source code, using watch/learn, UI exploring, reverse-API learning and reverse engineering of the shipped app. The God's Eye View source was used only as an answer key: Kheira's 24 explored skills covered 15 of the app's 44 abilities, 9 were duplicates, none had a read operation. Read /home/ngom/fleet-workspaces/trellis-harness/docs/68-skill-building-method-improvements.md (this card is item 9) and doc 67. Never name or hard-code God's Eye View or any app in Kheira code; test with small fake apps. " + ROW.format(ids="R121") + " Find code with Trail: trail skeleton mission/src/learn, trail ask 'explore session feature list sweep', trail ask 'apilearn capture ops'.",
         'The closing message of exploring (and the learn list in chat on request) lists the seed abilities: covered by a working skill, tried and failed (with the reason), not reached (time ran out / refused by the guard / needs a selection / needs a key). Plain words, one line each, most useful first.',
         "Tests first with small fake apps; unit tests in a subagent, one at a time under nice -n 19 (never in parallel)."],
  test='exploring a fake app ends with a coverage report listing covered / failed with reason / not reached for each seed item',
  out="any change on effibit01 or ryzen; anything app specific; page buttons where chat can do it; writes to an app without owner approval."),
 dict(key="frameshrink", who="t3-claude", pts=2, after=["extlink2"],
  title="D103 (Kheira v1.0.4): big add-on screen pictures are shrunk to fit, so the overlord still gets them",
  owns=[f"{P}/browser-ext/src/**", f"{P}/browser-ext/test/**", f"{P}/aux-node/src/browser_ext.ts", f"{P}/aux-node/src/browser_ext*.test.ts",
        f"{P}/mission/src/browserext/**", LEARN],
  accept=f"{F} --filter @trellis/browser-ext --filter @trellis/aux-node --filter @trellis/mission test && echo accept-ok",
  steps=["Why: D98 (merged) found the add-on sends screen pictures up to 1.5 MB while the core takes at most 512 KiB per publish; its fix "
         "keeps a picture over 480 KiB on the minion's own page only (CORE_FRAME_MAX_BYTES in aux-node/src/browser_ext.ts), so on a big or "
         "busy screen (a 3D globe) the overlord's picture of the tab stops updating. " + ROW.format(ids="D103") + " Read the D98 learning "
         "first. Find code with Trail: trail ask 'screencast jpeg quality frame', trail skeleton browser-ext/src/debugger_driver.ts.",
         "Fix at the source: the add-on keeps each frame under the core limit - start from the current quality, lower JPEG quality step by "
         "step and then scale the picture down (keeping the aspect) until it fits 480 KiB; the node re-encodes as a last resort if a frame "
         "still arrives too big; a frame is never just kept local. Keep the D84 rule (no redraw of the owner's tab).",
         "Tests first: a 1.2 MB frame reaches the publish path under 480 KiB and the overlord picture updates; small frames are unchanged. "
         "Unit tests in a subagent, one at a time under nice -n 19."],
  test="a 1.2 MB add-on frame is published under 480 KiB and reaches the overlord; small frames unchanged",
  out="page buttons; any change on effibit01 or ryzen."),
 dict(key="addonfix", who="t3-claude", pts=3, after=["frameshrink"],
  title="D104 (Kheira v1.0.4): add-on skills filed under the page's title; 'open a page' opens a new real Edge tab",
  owns=[f"{P}/browser-ext/src/**", f"{P}/browser-ext/test/**", f"{P}/aux-node/src/browser_ext.ts", f"{P}/aux-node/src/browser_ext*.test.ts",
        f"{P}/mission/src/browserext/**", f"{P}/mission/src/openapp/**", f"{P}/mission/src/learn/**", f"{P}/aux-node/src/wire_learn.ts",
        f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/aux-node/src/pane_route.ts", f"{P}/aux-node/src/pane_route*.test.ts", f"{P}/tools/src/pane*.ts", LEARN],
  accept=f"{F} --filter @trellis/browser-ext --filter @trellis/aux-node --filter @trellis/mission --filter @trellis/tools test && echo accept-ok",
  steps=["Why (automatic add-on test on effibit01, v1.0.4, 5 Dec 01:33-01:39, separate test Edge): (B8) a tab attached while its title was "
         "still the address ('127.0.0.1:47811/late-title') got its skills filed under the app '127.0.0.1:47811' and titled "
         "'127.0.0.1:47811: ...' although the page title became 'Kheira Late Title Notes'; exploring the same app filed 5 skills under "
         "'http://127.0.0.1:47811' (B5). (B9) the owner asked the agent to open https://example.org while the add-on was paired: no new "
         "pane, no new tab in Edge, yet the agent answered 'Done - example.org is now open in your real Edge via the add-on-attached tab' "
         "(a false success; it may have navigated the owner's attached tab instead). " + ROW.format(ids="D104") + " Find code with Trail: "
         "trail ask 'app name from tab title', trail ask 'open page real browser add-on new tab D65', trail callers openBrowserApp.",
         "Fix (B8/B5): the app name of an add-on tab follows the page's real title when it arrives (title updates after attach), else the "
         "site's name, never a bare address or URL; skills and exploring use that name; already-saved skills are refiled by the D102 "
         "check-up rule. Fix (B9): 'open <url>' while paired opens a NEW tab in the owner's Edge through the add-on (never navigates an "
         "attached tab away), attaches it, and the answer says done only when the new tab is listed; if the add-on cannot open tabs, say so "
         "plainly. Never claim a page is open without a pane or tab to show.",
         "Tests first through the real browser_ext wiring: late title -> app name updates and skills file under it; open url while paired -> "
         "one new attached tab, the attached owner tab keeps its address; add-on cannot open -> plain refusal, no 'Done'. Unit tests in a "
         "subagent, one at a time under nice -n 19."],
  test="late page titles rename the add-on app and its skills; 'open <url>' while paired opens and attaches a new Edge tab, never claims a page it did not open",
  out="page buttons; any change on effibit01 or ryzen."),
 dict(key="restartpic", who="t3-claude", pts=3, after=[],
  title="D105 (Kheira v1.0.6): after a Kheira restart, attached add-on tabs get live pictures again",
  owns=[f"{P}/aux-node/src/browser_ext.ts", f"{P}/aux-node/src/browser_ext*.test.ts", f"{P}/aux-node/src/panes.ts", f"{P}/aux-node/src/panes*.test.ts",
        f"{P}/mission/src/browserext/**", f"{P}/browser-ext/src/**", f"{P}/browser-ext/test/**", f"{P}/canvas/src/server/**", LEARN],
  accept=f"{F} --filter @trellis/aux-node --filter @trellis/mission --filter @trellis/browser-ext --filter @trellis/canvas test && echo accept-ok",
  steps=["Why (automatic test on effibit01 after the v1.0.5 install, 5 Dec 08:34-08:47): after Kheira restarted on the minion, the add-on "
         "tabs stayed attached and listed, but their frame count stayed at 1 and the overlord kept getting the same old picture. " + ROW.format(ids="D105|D92") +
         " D92 restarted the live picture after an add-on link drop; a node restart is a different path. Find code with Trail: trail ask "
         "'add-on tab live picture stream start', trail callers of the D92 resume code.",
         "Fix: when the node starts (or the add-on reconnects to a fresh node) every attached tab's live picture starts again within 5 s, "
         "without the owner re-attaching and without a redraw of the owner's tab (D84). The overlord picture updates again.",
         "Tests first: a node restart with a tab attached -> new frames arrive and last_seq grows; the D92 link-drop case still passes. "
         "Unit tests in a subagent, one at a time under nice -n 19."],
  test="after a node restart an attached add-on tab gets new frames within 5 s and the overlord picture changes",
  out="page buttons; any change on effibit01 or ryzen."),
 dict(key="poll", who="t3-agy", pts=2, after=[],
  title="D106 (Kheira v1.0.6): the overlord's Operation page polls lightly (under 3 requests a second)",
  owns=[f"{P}/mission/static/**", f"{P}/canvas/src/**", f"{P}/mission/src/minionui/**", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/canvas test && echo accept-ok",
  steps=["Why (same test, A2): with the overlord's Operation page open (one minion with two attached tabs), the page made 3.2 requests a "
         "second for 3 minutes (v1.0.4: 3.7); the light-polling limit is under 3. " + ROW.format(ids="D106") + " Find what polls with Trail: "
         "trail ask 'setInterval poll operation page canvas'.",
         "Fix: list every timer the Operation page runs and what it asks for; share requests that ask for the same thing, stop polling what "
         "is hidden, and slow what does not need to be fast, so the page stays under 2 requests a second idle, with nothing feeling slower "
         "(the canvas picture still updates every 1-2 s while shown).",
         "Tests first: a page test that counts requests over 60 s with a fake server stays under 2 a second; the shown canvas picture still "
         "refreshes. Unit tests in a subagent, one at a time under nice -n 19."],
  test="the Operation page idles under 2 requests a second over 60 s with a fake server; the shown canvas picture still refreshes every 1-2 s",
  out="page redesign; any change on effibit01 or ryzen."),
 dict(key="rerun", who="t3-claude", pts=5, after=["coverage"],
  title="R122 (Kheira v1.0.6): an ended mission can be set up again and rerun; its steps become skills",
  owns=[f"{P}/mission/src/**", f"{P}/mission/static/mission-setup.mjs", f"{P}/mission/static/mission-setup*.test.mjs", f"{P}/aux-node/src/missions.ts",
        f"{P}/aux-node/src/missions*.test.ts", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/tools/src/**", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/tools test && echo accept-ok",
  steps=["Why: Cheng 5 Dec: a completed mission can be set up again and rerun, so the system improves and turns all the steps into skills. " +
         ROW.format(ids="R122|R112|D29") + " Read the R112 (objective to steps, report) and D29 (Setting-up reopens setup) learnings first. "
         "Find code with Trail: trail ask 'mission ended report plan steps way', trail ask 'setting up reopens mission setup'.",
         "An ended mission (done or stopped) can be set up again and rerun: from chat (the agent does it through a tool when the owner says "
         "'run mission X again' or 'set up mission X again') and from Setting-up on its page (D29). It keeps its objective, apps and the earlier "
         "run reports; the rerun is a new run with its own plan, approval (R112c: approve once) and report. No duplicate mission.",
         "The planner plans the rerun again and prefers the skills learned last time (R112 order: skill, app's direct way, agent on the page).",
         "When the rerun ends: every step the agent worked out live is saved as a skill (blanks from typed values, R112b) for that app; every "
         "step that used a skill confirms it (test result kept) or, when it failed, hands it to the skill repair. The run report (R112f) adds "
         "one plain line on what improved since the last run (steps done by a skill before and now, time taken).",
         "Tests first with fake apps and a fake fleet: run a mission, rerun it, the second plan uses the skills saved from the first; the report "
         "says what improved; both run reports stay. Unit tests in a subagent, one at a time under nice -n 19."],
  test="a done mission rerun from chat plans with the skills its first run saved; new live steps become skills; the second report names what improved",
  out="any change on effibit01 or ryzen; anything app specific; page buttons where chat can do it (Setting-up already exists)."),
 dict(key="gevbench", who="t3-claude", pts=5, after=[],
  title="D108b (Kheira v1.0.7): exploring score: Kheira explores a God's Eye View copy on Ryzen, scored against 44 abilities",
  owns=["bench/explore-score/**", LEARN],
  accept="cd bench/explore-score && nice -n 19 node --test && echo accept-ok",
  steps=["Why: Cheng 5 Dec: 'yes go ahead' on the exploring fix plus a score. Exploring failed on the real app after three installs because no "
         "test ever ran it against a real app (unit tests use fake pages). " + ROW.format(ids="D108|R113") + " The answer key is "
         "/home/ngom/fleet-workspaces/trellis-harness/docs/66-gods-eye-view-objectives.md (44 abilities C1-C44); doc 67 next to it is the "
         "first, hand-made score (15 of 44). The app source is /home/ngom/fleet-workspaces/gods-eye-view/src (a Vite app with its own server). "
         "Find Kheira's explore pass with Trail: trail ask 'sweep features objective press save skill', trail skeleton "
         "aux/packages/mission/src/learn/objective.ts.",
         "Build a bench in bench/explore-score/ (NOT inside aux/packages; the product never reads it, and a test fails if any aux package "
         "imports or names it): (1) run-on-ryzen.sh: copies the God's Eye View source (no node_modules) to Ryzen's WSL (ssh ryzen, then "
         "wsl -e; see /home/ngom/trellis-demo/ryzen-test.sh for the copy and WSL pattern), installs it and serves it on a fixed local port; "
         "(2) a runner that runs Kheira's own exploring pass (the seed list read, then one objective per feature, the same code the explore "
         "session runs after the agent turn; no model, no tokens) with Kheira's own headless browser against that address for a set time "
         "(default 15 min), saves the skills to a temporary store and gives each one test run; (3) answer-key.json made from doc 66 (each "
         "ability: id, plain name, words and done-checks that identify it); (4) score.mjs: maps each saved skill to at most one ability and "
         "prints one line 'covers X of 44, Y working, Z duplicates, W misfiled' plus a JSON result.",
         "run-on-ryzen.sh streams its progress lines into /home/ngom/trellis-demo/ryzen-tests-live.log (the owner watches that file in herdr) "
         "and ends with one line EXPLORE_SCORE covers=X working=Y. Nothing runs on this Linux box except copying; never touch effibit01.",
         "Baseline: run it once on main as it is and commit the result as bench/explore-score/results/<date>-<commit>.json with the score "
         "line in the card result.",
         "Tests first (run here, small): the scorer on fixed skill lists (doc 67's 24 skills give 15 of 44 and the duplicates it lists), the "
         "no-product-import check. Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy."],
  test="score.mjs on doc 67's 24 saved skills prints covers 15 of 44 with its 8 duplicate groups; no aux package names bench/explore-score",
  out="changes to Kheira's exploring itself (card D108 does that); the agent's free-roam turn (needs a model); any change on effibit01."),
 dict(key="exploredrive", who="t3-claude", pts=5, after=[],
  title="D108 (Kheira v1.0.7): approved exploring always explores; buttons found after load via their panel; state checks",
  owns=[f"{P}/mission/src/learn/**", f"{P}/mission/src/assist/explore_chat*.ts", f"{P}/agent-runtime/src/**", f"{P}/aux-node/src/wire_learn.ts",
        f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/pane/src/driver/**", "skills/starter/explore-an-app/**", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/agent-runtime --filter @trellis/pane test && echo accept-ok",
  steps=["Why (automatic test on effibit01 after the v1.0.6 install, A16, 5 Dec 13:05): 'explore the God's Eye View app for 8 minutes and save "
         "what you learn as skills' was approved once, then saved 0 skills in 45 s. " + ROW.format(ids="D108") + " The D108 row lists the "
         "four causes found from the closing message. Read the R110b, R115, R119, R121 learnings first. Find code with Trail: trail ask "
         "'explore turn agent stop app_learn', trail ask 'press feature navigate look findOn', trail callers deriveCheck.",
         "Approved exploring always explores: the agent's app_learn stop ends only its own free-roam turn, never Kheira's own pass; the "
         "explore prompt no longer invites stopping because the app was explored before. Kheira's pass works first on the features that "
         "have no working (tested) skill, from the seed list and the last coverage report; a feature with a working skill is listed as "
         "'already covered by <skill>' and skipped.",
         "Found again after load: after each fresh load in press() (objective.ts) and the item-card pass, wait until the page is ready "
         "(the controls Kheira can see stop changing between two looks at least 1 s apart, up to 15 s) before looking for the button.",
         "Panel path: remember for each feature the presses that revealed it from the page's start view (for example opening a side panel "
         "before its switches appear) and replay them before looking for it; the saved skill starts with those steps.",
         "State in the name: a control whose name or state carries its state (': OFF' to ': ON', pressed, checked, expanded, selected) counts "
         "as changed when that state flips; that becomes the skill's done-check. Skip repeats that add nothing (each language of a language "
         "list after the first, each item of a list the item-card pass already covers).",
         "Tests first with a fake app page that draws its controls late, keeps 'Layer: OFF' switches inside a collapsed panel and changes "
         "only the switch's own name when pressed: the pass saves a skill for each switch with the panel path and the state check; an "
         "agent that calls stop in its first turn still gets Kheira's pass; a feature with a working skill is skipped. Unit tests in a "
         "subagent, one at a time under nice -n 19."],
  test="fake app with late controls and 'Layer: OFF' switches in a closed panel: the pass saves one skill per switch (panel path, state check) even when the agent stops at once",
  out="anything that names God's Eye View or any one app in product code; the bench (card D108b); any change on effibit01 or ryzen."),
 dict(key="rmpages", who="t3-agy", pts=3, after=[],
  title="R113a (Kheira v1.0.7): remove the old mission page and the old setup page (replaced by Operation and Welcome)",
  owns=[f"{P}/mission/static/**", f"{P}/mission/src/web/**", f"{P}/mission/src/*.test.ts", f"{P}/mission/src/ui/**", "core/e2e/e2e009/**", LEARN],
  accept=MTEST,
  steps=["Why: Cheng 5 Dec approved these removals from the R113 review (his yes per item is in docs/review/2026-12-05-stocktake/removal-list.md; items 1 and 2). Each item names the files, lines, evidence and tests; the evidence sections are in docs/review/2026-12-05-stocktake/code-review.md. Move the R48 checks in mission/static/mission.test.mjs to the mission-setup tests first. Before deleting anything, prove it is unused again on today's main with Trail (trail callers <symbol>, trail ask) and grep; if something turns out to be used, keep it and say so in the result.",
         "Delete what items 1 and 2 list (old mission page files, the mountChat part of chat.mjs, the /<id>/plan route, setup.html and the "
         "setup.css rules mission-setup.html does not use). Old addresses keep redirecting to the current pages (no 404 for a saved link).",
         "Tests: update the static-page tests and core/e2e/e2e009/rig_test.go:168 so they check the redirect instead of the old page. "
         "Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy."],
  test="GET /mission/ and the old setup address redirect to the current pages; the deleted files are no longer served",
  out="any page that is still linked; Operation, Team, Welcome, mission-setup behaviour; any change on effibit01 or ryzen."),
 dict(key="rmshell", who="t3-claude", pts=5, after=["rmpages"],
  title="R113b (Kheira v1.0.7): remove hidden old tabs, approval cards and the Approvals drawer tab (approvals live in chat)",
  owns=[f"{P}/mission/static/**", f"{P}/mission/src/**", f"{P}/aux-node/src/wire_tail_overlord.ts", f"{P}/aux-node/src/wire_tail_overlord*.test.ts", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node test && echo accept-ok",
  steps=["Why: Cheng 5 Dec approved these removals from the R113 review (his yes per item is in docs/review/2026-12-05-stocktake/removal-list.md; items 3, 4, 6, 7 and 8). Each item names the files, lines, evidence and tests; the evidence sections are in docs/review/2026-12-05-stocktake/code-review.md. Item 7: Cheng chose to remove the Approvals tab in the Operation page drawer so approvals live only in Agent Chat (R80); the approval badge goes with it, Alerts, Audit and Findings stay. F11 (the stale 2-minute approval countdown) goes away with it. Item 5 (rules editor) is NOT removed: card R113c puts it back on a page. Before deleting anything, prove it is unused again on today's main with Trail (trail callers <symbol>, trail ask) and grep; if something turns out to be used, keep it and say so in the result.",
         "Delete what items 3, 4, 6, 7 and 8 list; keep changes/rollout.ts and trust/recommend.ts (live). Approvals still reach the owner "
         "in Agent Chat on every page they did before.",
         "Tests: remove the tests of deleted code; keep a test that a pending approval shows in Agent Chat and nowhere else. Unit tests in a "
         "subagent, one at a time under nice -n 19."],
  test="a pending approval shows in Agent Chat; the Operation page drawer has Alerts, Audit and Findings but no Approvals tab or badge",
  out="the rules editor (R113c); chat approval behaviour; any change on effibit01 or ryzen."),
 dict(key="rulespage", who="t3-agy", pts=3, after=["rmshell"],
  title="R113c (Kheira v1.0.7): the policy rules editor comes back as a Rules tab in the Operation page drawer",
  owns=[f"{P}/mission/static/**", f"{P}/mission/src/rules/**", f"{P}/mission/src/ui/**", LEARN],
  accept=MTEST,
  steps=["Why: R113 review item 5 (docs/review/2026-12-05-stocktake/removal-list.md): the policy rules editor (rules-tab.mjs, rules.css, mission/src/rules/api.ts) is the only screen "
         "to edit policy rules and no page shows it. Cheng 5 Dec chose to put it back on a page, not delete it. " + ROW.format(ids="R113") +
         " Find code with Trail: trail skeleton aux/packages/mission/static/rules-tab.mjs, trail ask 'operation page drawer tabs'.",
         "Mount the existing rules editor as a Rules tab in the Operation page drawer, next to Alerts, Audit and Findings, styled like them. "
         "It loads only when opened (no polling while closed).",
         "Tests first: the drawer lists a Rules tab; opening it shows the rules from the API; saving a rule still works. " + BRIDGE +
         " Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy."],
  test="the Operation page drawer has a Rules tab that shows and saves policy rules, and makes no requests while closed",
  out="changing how rules work; any change on effibit01 or ryzen."),
 dict(key="rmlearn", who="t3-agy", pts=2, after=[],
  title="R113d (Kheira v1.0.7): remove the old Learn API / Watch me starters and the add-on's own Watch/Learn approve cards",
  owns=[f"{P}/browser-ext/src/**", f"{P}/browser-ext/test/**", f"{P}/mission/src/browserext/http.ts", f"{P}/mission/src/browserext/http*.test.ts",
        f"{P}/mission/static/learn.css", f"{P}/mission/static/learn*.test.mjs", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/browser-ext test && echo accept-ok",
  steps=["Why: Cheng 5 Dec approved these removals from the R113 review (his yes per item is in docs/review/2026-12-05-stocktake/removal-list.md; items 9 and 10). Each item names the files, lines, evidence and tests; the evidence sections are in docs/review/2026-12-05-stocktake/code-review.md. Item 10: Cheng chose to drop the add-on side panel own Watch/Learn Approve/Deny cards and keep only the chat buttons. Before deleting anything, prove it is unused again on today's main with Trail (trail callers <symbol>, trail ask) and grep; if something turns out to be used, keep it and say so in the result.",
         "Delete what items 9 and 10 list. The stop routes stay. A Watch/Learn approval in the add-on is answered with the chat buttons only.",
         "Tests: a Watch/Learn approval in the add-on side panel shows once (chat buttons) and approving it starts the one Watch/Learn. "
         "Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy."],
  test="the add-on side panel shows one Watch/Learn approval (chat buttons) and approving it starts Watch/Learn",
  out="Watch/Learn itself; any change on effibit01 or ryzen."),
 dict(key="rmserver", who="t3-claude", pts=3, after=["rmshell", "exploredrive"],
  title="R113e (Kheira v1.0.7): remove unused server code: old handover timer, clean-up route, voice benchmark, unused exports",
  owns=[f"{P}/aux-node/src/handover.ts", f"{P}/aux-node/src/handover*.test.ts", f"{P}/mission/src/**", f"{P}/aux-node/src/wire_learn.ts",
        f"{P}/aux-node/src/index.ts", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node test && echo accept-ok",
  steps=["Why: Cheng 5 Dec approved these removals from the R113 review (his yes per item is in docs/review/2026-12-05-stocktake/removal-list.md; items 11, 12, 14 and 16). Each item names the files, lines, evidence and tests; the evidence sections are in docs/review/2026-12-05-stocktake/code-review.md. Cheng said NO to item 13 (keep JEV slot filling, mission/src/fast/slots.ts) and NO to item 15 (keep the Electron path): do not touch them. Before deleting anything, prove it is unused again on today's main with Trail (trail callers <symbol>, trail ask) and grep; if something turns out to be used, keep it and say so in the result.",
         "Delete what items 11, 12, 14 and 16 list (the speaking flag goes with its tests). The daily/weekly handover still runs on cron; "
         "the agent's clean-up tool still works.",
         "Tests: remove tests of deleted code only. Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy."],
  test="the cron handover and the agent clean-up tool still pass their tests after the removals",
  out="items 13, 15, 17; any change on effibit01 or ryzen."),
 dict(key="rmspikes", who="t3-agy", pts=2, after=[],
  title="R113f (Kheira v1.0.7): remove the old experiments (spikes) and their CI and workspace entries",
  owns=["aux/spikes/**", "core/spikes/**", "aux/pnpm-workspace.yaml", "aux/pnpm-lock.yaml", f"{P}/memory/src/model-files.ts",
        f"{P}/memory/src/model-files*.test.ts", ".github/**", "scripts/go-tags.sh", "core/go.mod", "core/go.sum", LEARN],
  accept=f"{F} --filter @trellis/memory --filter @trellis/mission test && echo accept-ok",
  steps=["Why: Cheng 5 Dec approved these removals from the R113 review (his yes per item is in docs/review/2026-12-05-stocktake/removal-list.md; items 18 to 21). Each item names the files, lines, evidence and tests; the evidence sections are in docs/review/2026-12-05-stocktake/code-review.md. Before deleting anything, prove it is unused again on today's main with Trail (trail callers <symbol>, trail ask) and grep; if something turns out to be used, keep it and say so in the result.",
         "Delete the spike folders items 18-21 list, the pi-socket workspace line and its lockfile entry (pnpm install --lockfile-only, no "
         "other dependency changes), the embedding fallback folder line, and any CI or build step that runs a deleted spike.",
         "Check: go vet and go test for core still pass without the core spikes; pnpm install --frozen-lockfile works. Unit tests in a "
         "subagent, one at a time under nice -n 19."],
  test="pnpm install --frozen-lockfile passes and core builds and tests without the spike folders",
  out="R75 desktop code in the product (item 17 waits); any change on effibit01 or ryzen."),
 dict(key="helpers", who="t3-claude", pts=3, after=["rmserver"],
  title="R113g (Kheira v1.0.7): one safe JSON save helper for all state files; one id and one flow-nav helper",
  owns=[f"{P}/mission/src/**", f"{P}/mission/static/flow-nav.mjs", f"{P}/skills/src/**", f"{P}/tools/src/**", f"{P}/fleet/src/**",
        f"{P}/aux-node/src/handover.ts", f"{P}/aux-node/src/handover*.test.ts", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/skills --filter @trellis/tools --filter @trellis/fleet test && echo accept-ok",
  steps=["Why: Cheng 5 Dec approved these removals from the R113 review (his yes per item is in docs/review/2026-12-05-stocktake/removal-list.md; items 22). Each item names the files, lines, evidence and tests; the evidence sections are in docs/review/2026-12-05-stocktake/code-review.md. This card also fixes the review defects F8 (state files written in place: fleet/src/minion/update.ts:49 first, aux-node/src/handover.ts:274, the rest listed in F8), F9 (chat-work.json saved twice at once) and F10 (maps never pruned in wire_learn.ts). Before deleting anything, prove it is unused again on today's main with Trail (trail callers <symbol>, trail ask) and grep; if something turns out to be used, keep it and say so in the result.",
         "One shared atomic JSON save (temp file + rename, the way assist.ts does it since ed2c0d20/277187fc) used by every state file the "
         "review lists; one UUIDv7 helper instead of 3; one flow-nav instead of 2. chat-work.json saves chain on one promise. Prune the two "
         "wire_learn maps on detach / with a size cap.",
         "Tests first: two saves at once leave a valid file for each state file; a read during a save never sees half a file. Unit tests in "
         "a subagent, one at a time under nice -n 19."],
  test="concurrent saves of each state file leave valid JSON and a read mid-save never sees half a file",
  out="changing what the files hold; any change on effibit01 or ryzen."),
 dict(key="onestart", who="t3-claude", pts=3, after=["rmshell"],
  title="R113h (Kheira v1.0.7): one start rule: the Start button approves the plan once, the same way chat does",
  owns=[f"{P}/aux-node/src/missions.ts", f"{P}/aux-node/src/missions*.test.ts", f"{P}/mission/src/runner/**", f"{P}/mission/src/plan/**",
        f"{P}/mission/static/operate*.mjs", f"{P}/mission/static/operate*.test.mjs", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node test && echo accept-ok",
  steps=["Why: R113 review defect F2 (Cheng 5 Dec: the review's changes go into v1.0.7). The row in docs/review/2026-12-05-stocktake/code-review.md section 3 gives the file:line, evidence and a fix sketch; prove the cause again on today's main with Trail (trail callers, trail ask) before changing anything. Start (aux-node/src/missions.ts startMission) starts without plan_approved, so in Apprentice mode each machine "
         "asks again, while chat approves the plan once (R112c).",
         "Pressing Start shows the plan and asks for the one plan approval the chat uses; once approved, the run starts with plan_approved "
         "and no machine asks again for the same plan. Starting from chat is unchanged.",
         "Tests first: Start on a planned mission asks once and runs without per-machine asks; chat start still asks once. Unit tests in a "
         "subagent, one at a time under nice -n 19."],
  test="Start on a planned mission asks for one plan approval and no machine asks again",
  out="new buttons; mode rules beyond the plan approval; any change on effibit01 or ryzen."),
 dict(key="restartfix", who="t3-claude", pts=3, after=[],
  title="R113i (Kheira v1.0.7): a minion keeps its task link after a core restart; restart makes no EPIPE noise",
  owns=[f"{P}/aux-node/src/fleet.ts", f"{P}/aux-node/src/fleet*.test.ts", f"{P}/aux-node/src/main.ts", f"{P}/aux-node/src/main*.test.ts",
        "core/internal/supervisor/**", LEARN],
  accept=f"{F} --filter @trellis/aux-node --filter go test && echo accept-ok",
  steps=["Why: R113 review defect F4 and F5 (Cheng 5 Dec: the review's changes go into v1.0.7). The row in docs/review/2026-12-05-stocktake/code-review.md section 3 gives the file:line, evidence and a fix sketch; prove the cause again on today's main with Trail (trail callers, trail ask) before changing anything. F4: fleet.subscribe never reconnects after a core-only restart, so a minion stops getting task.assign/cancel "
         "until aux restarts. F5: a Windows restart stops core first and aux ~10 s later, and aux logs every failed call ('read EPIPE' x10, "
         "test A23).",
         "F4: on close or error the subscription comes back by itself (same backoff as the heartbeat) and a test task reaches the minion "
         "after a core restart. F5: restart stops aux before core (or aux treats calls failing during a shutdown as quiet), so a restart "
         "logs no EPIPE lines.",
         "Tests first: fake core closes the subscription socket -> aux resubscribes and receives the next task.assign; shutdown with calls in "
         "flight logs nothing at error level. Go supervisor test for the stop order. Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy."],
  test="after the core socket closes, aux resubscribes and gets the next task; a shutdown logs no EPIPE errors",
  out="any change on effibit01 or ryzen."),
 dict(key="addonok", who="t3-agy", pts=2, after=["rmlearn"],
  title="R113j (Kheira v1.0.7): the add-on says Done only when the tab really reached the page; it says Kheira, not Trellis",
  owns=[f"{P}/mission/src/browserext/service.ts", f"{P}/mission/src/browserext/service*.test.ts", f"{P}/aux-node/src/browser_ext.ts",
        f"{P}/aux-node/src/browser_ext*.test.ts", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node test && echo accept-ok",
  steps=["Why: R113 review defect F6 and F12 (Cheng 5 Dec: the review's changes go into v1.0.7). The row in docs/review/2026-12-05-stocktake/code-review.md section 3 gives the file:line, evidence and a fix sketch; prove the cause again on today's main with Trail (trail callers, trail ask) before changing anything. F6: add-on navigate reports ok on a bare ack (mission/src/browserext/service.ts:997-999), so the agent "
         "said 'Done, opened in your real Edge' when nothing opened (test B9). F12: two add-on link messages still say 'Trellis' "
         "(aux-node/src/browser_ext.ts:280,286).",
         "Navigate is ok only when the tab's address reached the asked site within its time limit; otherwise ok:false with a plain reason "
         "the agent repeats. The two messages say Kheira.",
         "Tests first: a fake add-on that acks but never changes the tab address -> ok:false and the agent's tool result says it did not "
         "open; the names test finds no visible 'Trellis'. Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy."],
  test="a navigate that is acked but never reaches the page returns ok:false with a plain reason",
  out="inside names (R105); any change on effibit01 or ryzen."),
 dict(key="approvalttl", who="t3-claude", pts=3, after=["rmshell", "exploredrive"],
  title="R113k (Kheira v1.0.7): every approval runs out after 15 minutes ('ran out of time'); Stop closes open approvals",
  owns=[f"{P}/mission/src/assist/**", f"{P}/mission/static/assist-panel*.mjs", f"{P}/mission/static/assist-panel*.test.mjs", f"{P}/aux-node/src/wire_learn.ts",
        f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/pane/src/**", f"{P}/browser-ext/src/sidepanel*.ts", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/pane --filter @trellis/browser-ext test && echo accept-ok",
  steps=["Why: Cheng 5 Dec: 'approval should run out after 15 mins' (R113 review defect F3, and F13 which follows from it; rows in docs/review/2026-12-05-stocktake/code-review.md"
         " section 3). Today explore/run approvals never expire (mission/src/assist/approvals.ts deadline 0) and pane approvals end as "
         "'pending+late'; a pending approval keeps the chat panel polling every 1.5 s (assist-panel.mjs:986-990). Find code with Trail: "
         "trail ask 'approval deadline expires pending', trail callers of the approval create function.",
         "Every approval (explore, run, plan, pane, Watch/Learn, add-on) has one 15-minute limit. When it runs out, the card says "
         "'ran out of time' in plain words, the waiting action is refused (not done), and the agent is told so. 'stop' in chat (and Stop on "
         "the page) closes every open approval for that chat as 'stopped'. The add-on side panel shows the same countdown and end.",
         "Polling: after an approval ends nothing keeps the fast poll; with an approval open longer than 1 minute the panel polls at most "
         "every 5 s.",
         "Tests first with a fake clock: each kind of approval ends at 15 min with 'ran out of time' and its action is not done; stop closes "
         "open approvals; the panel slows its poll. Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy."],
  test="with a fake clock every kind of approval ends at 15 minutes as 'ran out of time' and its action is not done; stop closes open approvals",
  out="new approval screens; any change on effibit01 or ryzen."),
 dict(key="missionapps", who="t3-claude", pts=8, after=["onestart"],
  title="R113l (Kheira v1.0.7): mission steps can use desktop apps and the owner's attached tabs, not only web apps",
  owns=[f"{P}/aux-node/src/wire_services.ts", f"{P}/aux-node/src/wire_services*.test.ts", f"{P}/aux-node/src/missions.ts", f"{P}/aux-node/src/missions*.test.ts",
        f"{P}/mission/src/runner/**", f"{P}/mission/src/plan/**", f"{P}/pane/src/desktop/**", f"{P}/aux-node/src/panes.ts", f"{P}/aux-node/src/panes*.test.ts",
        f"{P}/aux-node/src/browser_ext.ts", f"{P}/aux-node/src/browser_ext*.test.ts", "docs/69-mission-apps.md", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/pane test && echo accept-ok",
  steps=["Why: Cheng 5 Dec: 'mission should be able to use desktop apps and your attached apps' (R113 review defect F7, docs/review/2026-12-05-stocktake/code-review.md"
         " section 3: aux-node/src/wire_services.ts paneAppHost.open throws 'no <source> app host on this node' for anything but web, and "
         "owner-attached add-on tabs are never used by a mission). Read the R68, D48 and R112 learnings first. Find code with Trail: trail "
         "ask 'mission app host open pane task', trail skeleton aux-node/src/wire_services.ts, trail ask 'desktop app launch locate uia'.",
         "Design first (commit docs/69-mission-apps.md, one page, plain words): how a mission step names its app (web address, desktop app "
         "by name, or 'the tab the owner attached for X'), how the planner picks among them, and what the owner sees and approves.",
         "Desktop apps: the app host opens or finds the desktop app on the step's machine (pane/src/desktop launch/locate, the R100a desktop "
         "picture) and gives the step's agent that window to work in, with the same one-window-per-app-per-mission rule as web (D48) and "
         "the same closing rules (R68). A machine without desktop support says so plainly in the plan, before the run.",
         "Attached tabs: when the owner has attached a tab of the step's app in the add-on, the step uses that tab (after the plan approval) "
         "instead of opening its own copy; the mission never closes the owner's tab.",
         "Tests first with fake hosts: a plan with a desktop step and a step on an attached tab runs both; the attached tab is used, not "
         "copied, and stays open after the mission; a node without desktop support fails the plan check with a plain reason. Unit tests "
         "in a subagent, one at a time under nice -n 19."],
  test="a mission with a desktop-app step and an attached-tab step runs both; the owner's tab is used and left open; no desktop support is refused at plan time",
  out="desktop Watch me (R75-8 waits); any change on effibit01 or ryzen."),
 dict(key="gevbench2", who="t3-claude", pts=3, after=["gevbench"],
  title="D108c (Kheira v1.0.7): the exploring score really runs on Ryzen and saves the first baseline result",
  owns=["bench/explore-score/**", LEARN],
  accept="cd bench/explore-score && nice -n 19 node --test && ls results/*.json && echo accept-ok",
  steps=["Why: the D108b bench (bench/explore-score, merged) failed on its first real run on Ryzen (5 Dec 13:56): right after opening the "
         "God's Eye View copy, 'CDP call Accessibility.getFullAXTree timed out after 15000ms'. The app is a 3D globe; in WSL the headless "
         "browser draws it with software graphics (--disable-gpu, swiftshader) and the page is too busy to answer. See the run in "
         "/home/ngom/trellis-demo/ryzen-tests-live.log (lines with ac50ff97cb). " + ROW.format(ids="D108"),
         "THIS CARD MAY use ssh ryzen and Ryzen's WSL (as run-on-ryzen.sh does) to run and debug the bench. Never touch Kheira's own install "
         "on Ryzen (nothing under C:\\ProgramData\\Trellis, no service changes, no restarts) and never connect to effibit01.",
         "Make the run work, best option first: (a) use Ryzen's real graphics: start a separate Chrome on the Windows side of Ryzen with "
         "its own temporary profile and a remote-debugging port reachable from WSL, and have run-explore.mjs connect to it instead of "
         "launching its own; or (b) WSL GPU (/dev/dxg) with a GPU-backed angle; or (c) slow the page's drawing for the bench only (smaller "
         "window, background-tab throttling) plus waiting until the page answers before the first read. Close the bench's browser at the end.",
         "Run run-on-ryzen.sh --minutes 15 --save on today's main and commit results/<date>-<commit>.json; put the EXPLORE_SCORE line in "
         "the card result.",
         "Tests: keep the bench's node tests passing; add one for the connect-to-existing-browser option. Run them with "
         "/home/ngom/.local/bin/heavy node --test (one file at a time), never as parallel suites on this box."],
  test="run-explore.mjs can connect to an already running browser by its debugging address instead of launching one",
  out="Kheira product code; Kheira's install on Ryzen; effibit01."),
 dict(key="exploredrive2", who="t3-claude", pts=3, after=["exploredrive"],
  title="D108d (Kheira v1.0.7): exploring starts from the app's start view, uses the time given, lists each add-on tab once",
  owns=[f"{P}/mission/src/learn/**", f"{P}/mission/src/assist/explore_chat*.ts", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node test && echo accept-ok",
  steps=["Why: the second God's Eye View test on effibit01 (5 Dec 13:36, old skills removed, fresh chat, 8 minutes approved) after D108 was "
         "written: the agent explored only the screen the tab was left on (an overlay), ended after ~1.5 of 8 minutes, and saved 1 skill whose "
         "test failed at step 1 (a click on a popover). Kheira's pass then skipped 24 features: the overlay does not come back on a fresh "
         "load. The R113 review (docs/review/2026-12-05-stocktake/code-review.md F1) also found each add-on tab listed twice in "
         "aux-node/src/wire_learn.ts explorePort.panes() (ctl.list() already holds the add-on tabs, then ext.list() adds them again). "
         + ROW.format(ids="D108") + " Read the D108 learning first (ready wait, panel path, state-in-name check).",
         "Start view: an approved explore first loads the app's start address fresh (its origin's home, or the address it was opened on), "
         "so the agent and the pass start from the same view, not from an overlay the tab was left on.",
         "Time used: when the agent's turn ends early, further turns and Kheira's pass go on until the time the owner gave is used or every "
         "pending feature has been tried; the closing message says how many minutes were used.",
         "No popover first: a saved skill never starts with a step that only opens a popover or menu its next step does not use; such a "
         "leading step is dropped before saving.",
         "One row per tab: explorePort.panes() lists each add-on tab once (drop ctl rows that are add-on tabs or dedupe by pane_id).",
         "Tests first with fake pages: a tab left on an overlay -> exploring starts on the start view; an agent that stops at once -> the "
         "pass keeps going until the time; a recording that starts with an unused popover click saves without it; one attached add-on "
         "tab -> one row and one approval. " + "Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy."],
  test="a tab left on an overlay starts exploring from the start view, an early agent stop still uses the given time, and one add-on tab gives one row",
  out="anything that names one app; any change on effibit01 or ryzen."),
 dict(key="slashcmd", who="t3-claude", pts=5, after=["approvalttl"],
  title="R123 (Kheira v1.0.7): chat commands /new, /stop, /steer and /btw in every Agent Chat",
  owns=[f"{P}/mission/src/assist/**", f"{P}/mission/static/assist-panel*.mjs", f"{P}/mission/static/assist-panel*.test.mjs", f"{P}/mission/static/assist-panel*.css", f"{P}/mission/src/minionui/**",
        f"{P}/agent-runtime/src/**", f"{P}/browser-ext/src/sidepanel*.ts", f"{P}/browser-ext/static/**", f"{P}/browser-ext/test/**", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/agent-runtime --filter @trellis/browser-ext test && echo accept-ok",
  steps=["Why: Cheng 5 Dec: 'see if can add to the current build some chat command like /new, /stop /steer and /btw'. " + ROW.format(ids="R123") +
         " Parts exist already: a new chat (POST /mission/api/assist/new, the New chat button), 'stop' ending a turn, and turn.steer in "
         "agent-runtime/src/loop.ts (steerQueue: owner text waiting for the next model call of the running turn). Find code with Trail: "
         "trail ask 'assist new chat session', trail ask 'stop ends turn', trail callers steer.",
         "Commands, typed at the start of a chat message, the same in the overlord and minion pages' Agent Chat and the add-on side panel: "
         "/new starts a fresh chat (same as New chat); /stop ends the running turn (same as stop) and closes its open approvals; "
         "/steer <text> adds the text to the RUNNING turn without stopping it (turn.steer; with no turn running it is kept for the next "
         "turn) and shows 'steering: <text>' in the chat; /btw <question> gets a short side answer from the same agent with the current "
         "chat as context, without stopping, changing or adding to the running task, shown as a side note.",
         "Typing '/' in the chat box shows the four commands with one plain line each. An unknown /word is sent as normal text. Commands "
         "work while the agent is busy (that is their point): they never wait behind the running turn.",
         "Tests first: each command on each chat surface with a fake agent; /steer during a running turn reaches the next model call of "
         "that same turn; /btw answers while a turn runs and the turn's history does not include it; /stop and /new while busy. " + "Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy."],
  test="/steer during a running turn reaches that turn's next model call; /btw answers while it runs and stays out of its history",
  out="new buttons beyond the '/' hint; any change on effibit01 or ryzen."),
 dict(key="verbose", who="t3-claude", pts=5, after=["slashcmd"],
  title="R124 (Kheira v1.0.7): Agent Chat shows what the agent is doing, step by step (verbose on by default, /verbose)",
  owns=[f"{P}/mission/src/assist/**", f"{P}/mission/static/assist-panel*.mjs", f"{P}/mission/static/assist-panel*.test.mjs", f"{P}/mission/static/*.css",
        f"{P}/mission/src/minionui/**", f"{P}/agent-runtime/src/**", f"{P}/aux-node/src/wire_*.ts", f"{P}/aux-node/src/wire_*.test.ts",
        f"{P}/browser-ext/src/sidepanel*.ts", f"{P}/browser-ext/static/**", f"{P}/browser-ext/test/**", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/agent-runtime --filter @trellis/aux-node --filter @trellis/browser-ext test && echo accept-ok",
  steps=["Why: Cheng 5 Dec: 'i cannot know what the agent is doing beside the thinking remark ... There should verbose in the chat like "
         "chatboard with verbose turn on.' " + ROW.format(ids="R124") + " The agent runtime already records each turn's tool calls, "
         "steers and results (agent-runtime/src/loop.ts, the turn ledger events); the chat only shows 'Thinking...'. Find code with Trail: "
         "trail ask 'thinking indicator assist panel', trail ask 'turn ledger events tool call result', trail callers of the assist stream.",
         "While a turn runs, the Agent Chat shows one short live line per step under the 'Thinking' line, in plain words: the skill it "
         "opened ('opened skill: Turn on live flight'), each tool or page action with its target ('clicked Live Flights', 'opened "
         "example.com', 'read the page'), each result (done / failed: <reason>), an approval it is waiting for, and a steer it received. "
         "Long arguments are cut to one line; secrets and typed passwords are never shown. When the turn ends the steps fold into one "
         "'N steps' line the owner can open again.",
         "Verbose is on by default; a small toggle in the chat header and the /verbose command (on|off) switch it per chat; the setting is "
         "remembered. Same on the overlord and minion pages' Agent Chat and in the add-on side panel. The lines arrive on the chat's "
         "existing live stream (no new polling).",
         "Tests first with a fake agent turn that opens a skill, calls two tools (one fails) and waits for an approval: the chat shows the "
         "lines in order, live, folds them at the end, hides a password argument, and shows nothing extra with verbose off. " + "Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy."],
  test="a fake turn's skill, tool calls, failure and approval show as live lines in order, fold at the end, and hide a typed password",
  out="changing what the agent does; any change on effibit01 or ryzen."),
 dict(key="longturn", who="t3-claude", pts=5, after=["verbose"],
  title="R125 (Kheira v1.0.7): a long task does not stop at 50 tool calls; waits are not steps; learned skills are tried first",
  owns=[f"{P}/agent-runtime/src/**", f"{P}/tools/src/**", f"{P}/mission/src/assist/**", f"{P}/skills/src/**", LEARN],
  accept=f"{F} --filter @trellis/agent-runtime --filter @trellis/tools --filter @trellis/mission --filter @trellis/skills test && echo accept-ok",
  steps=["Why: Cheng's own run on effibit01 (5 Dec 14:54): 'identify any aircraft leaving Changi and track it till its destination, using "
         "God's Eye View and its skills, show every step'. The agent stopped after 5 minutes with 'reached tool_cap (50)' and the owner had "
         "to type 'continue'. From effibit01's own log (node.db chunks, session minion-page): 77 tool calls in all; 47 pane_act and 22 "
         "pane_snapshot; about 15 of the pane_act calls were just 'wait N s'; about 30 calls went to moving the map camera to Changi "
         "(search, type, click, reload with an address, arrow keys) because the app put the address back; it opened 3 of its own skills "
         "with skill_view but never ran a learned skill (run_skill), although 'Search and fly to a place' and 'Turn on live flight' are "
         "learned for that app. " + ROW.format(ids="R125") + " Find code with Trail: trail ask 'tool_calls cap reached turn', trail ask "
         "'run_skill learned skills', trail skeleton agent-runtime/src/loop.ts.",
         "No silent stop: when a turn reaches its tool-call limit while the owner's task is not done, the agent posts one plain line ('50 "
         "steps used; still working on: <what>') and carries on by itself up to 3 times the limit; only then it stops and asks 'keep "
         "going?'. A wait does not count as a step (pane_act kind wait, or a wait folded into the next action).",
         "Learned skills first: the turn's prompt names the learned skills of the app on the owner's pane (name, test status) and the rule: "
         "for a task one of them fits, run it with run_skill before working by hand; a working skill that fits is always tried first. "
         "Skills the agent opens with skill_view stay as they are.",
         "Tests first: a fake turn that needs 70 calls runs to the end with one 'still working' line and no owner 'continue'; 10 waits in "
         "a turn do not count; with a learned working skill that fits the ask, the first action is run_skill. " + "Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy."],
  test="a fake 70-call turn finishes with one 'still working' line and no owner continue; waits do not count; a fitting learned skill runs first",
  out="missions' own step runner (R112); anything app specific; any change on effibit01 or ryzen."),
 dict(key="exploresafe", who="t3-claude", pts=3, after=["exploredrive2"],
  title="D108e (Kheira v1.0.7): exploring never leaves the app changed (language, layout): it puts settings back",
  owns=[f"{P}/mission/src/learn/**", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", "bench/explore-score/**", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node test && cd bench/explore-score && nice -n 19 node --test && echo accept-ok",
  steps=["Why: the exploring score on Ryzen (5 Dec 15:47, code with D108 + D108d, 15 min): 24 skills saved, but every one of the 24 test "
         "runs failed, while a 4-minute run of the same code had 10 of 18 working. In the 15-minute run the pass pressed 'Deutsch DE' "
         "(and 'Dock to the right', 'Minimize panel', 'Open the Settings tab'): the app switched its whole screen to German and moved its "
         "panels, and it keeps that after a reload, so no English button name could be found again in the test runs. The same would "
         "happen to the owner's own app. " + ROW.format(ids="D108") + " Find code with Trail: trail ask 'risky names explore guard', "
         "trail skeleton aux/packages/mission/src/learn/objective.ts.",
         "Exploring never leaves the app changed for the owner: a press that changes how the whole app looks or reads (language or region "
         "choices, layout and docking, themes, units, panel size) is tried once per kind at most and is put back at once (press the "
         "original choice again, or skip it if it cannot be put back); a language list is not explored item by item. At the end of "
         "exploring, Kheira checks the start view still shows the names it saw at the start; if not, it says so plainly in the closing "
         "message.",
         "Bench: each test run starts from the app's start address with the app's saved settings as they were before exploring (the bench "
         "clears the test browser's site storage before the explore pass and keeps a copy to restore), so a change made during exploring "
         "shows as a finding, not as 24 failed tests.",
         "Tests first with a fake app whose language list changes every button name: exploring presses at most one language, puts it back, "
         "and saved skills still pass their test runs. " + "Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy."],
  test="a fake app with a language switch: exploring tries at most one language, switches it back, and every saved skill still passes its test",
  out="anything that names one app; any change on effibit01 or ryzen's Kheira install."),
 dict(key="benchagent", who="t3-claude", pts=5, after=["exploresafe"],
  title="D108f (Kheira v1.0.7): the exploring score includes the agent's own exploring turn, so goal-level abilities count",
  owns=["bench/explore-score/**", LEARN],
  accept="cd bench/explore-score && nice -n 19 node --test && ls results/*agent*.json && echo accept-ok",
  steps=["Why: Cheng 5 Dec: 'How is 12 ability out of 44 is good? that is less than 50%.' and he chose to include the agent in score runs "
         "(it costs model tokens per run). The bench today runs only Kheira's own button pass (no model), so goal-level abilities that need "
         "the agent (find and follow one aircraft, count aircraft in an area, aircraft details, directions, a brief on an area: answer key "
         "C8, C9, C10, C30-C33) can never count. " + ROW.format(ids="D108|R127"),
         "THIS CARD MAY use ssh ryzen and Ryzen's WSL (as run-on-ryzen.sh does). Never touch Kheira's own install on Ryzen, never effibit01.",
         "Add --agent to run-on-ryzen.sh / run-explore.mjs: run the real explore session the way the owner's 'explore <app> for N minutes' "
         "does (explore_chat.ts createExploreChat with a real agent turn from agent-runtime, then Kheira's pass, then one test run per "
         "skill). The model and key come from the same place a Kheira node reads them (find with Trail: trail ask 'agent profile model "
         "provider key'); the key is passed to Ryzen only for the run and never written to the bench results or logs. A token cap per run "
         "(default 400k tokens) stops the run plainly.",
         "Run it once on today's main: run-on-ryzen.sh --minutes 15 --agent --save, commit results/<date>-<commit>-agent.json, and put the "
         "EXPLORE_SCORE line and the tokens used in the card result.",
         "Tests: the bench's node tests stay green; add one that --agent refuses to start without a model key and never prints the key. "
         "Run them with /home/ngom/.local/bin/heavy node --test (one file at a time)."],
  test="--agent refuses to start without a model key and never prints the key",
  out="Kheira product code; Kheira's install on Ryzen; effibit01."),
 dict(key="missionctl", who="t3-claude", pts=3, after=["missionapps"],
  title="R113m (Kheira v1.0.7): a mission keeps the machine and app the owner picked; the owner can stop a running mission",
  owns=[f"{P}/aux-node/src/missions.ts", f"{P}/aux-node/src/missions*.test.ts", f"{P}/mission/src/plan/**", f"{P}/mission/src/runner/**",
        f"{P}/mission/src/web/**", f"{P}/mission/src/store/**", f"{P}/mission/static/mission-setup*.mjs", f"{P}/mission/static/operate*.mjs",
        f"{P}/mission/static/operate*.test.mjs", f"{P}/mission/src/chat/**", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node test && echo accept-ok",
  steps=["Why: writing the Changi mission acceptance check (R127, ~/trellis-demo/e2e-effibit01.py M1) found two gaps that R113l did not cover. "
         + ROW.format(ids="R127|R113l") + " Read the R113l learning and docs/69-mission-apps.md first. Find code with Trail: trail ask "
         "'planner named machine objective', trail ask 'mission stop blocked archive'.",
         "Pin: the machine(s) and app(s) the owner picks in mission setup (or names when creating a mission through the API: fields.machines, "
         "fields.systems, an attached tab) are kept on the mission and the planner puts every step there, without the owner writing the "
         "machine's name in the objective (today the planner only reads names in the text: mission/src/plan/turn.ts:143, 296-346).",
         "Stop: the owner can stop a RUNNING mission (today POST /mission/api/<id>/stop works only on a blocked mission, aux-node/src/"
         "missions.ts:962-975, and archiving a running one closes its panes, maybe the owner's attached tab): 'stop mission' in chat, the "
         "Operation page's Stop and the stop route end every running step on every machine at once, keep the owner's attached tabs and "
         "opened apps, and write the end report (R112f) saying it was stopped and what was done.",
         "Tests first with a fake fleet: a mission created with machines:[effibit01] and an attached-tab app plans every step there with an "
         "objective that never names the machine; stopping a running mission ends its steps, keeps the attached tab, and writes the end "
         "report. " + "Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy."],
  test="a mission pinned to one machine plans there without naming it; stopping a running mission ends its steps, keeps the attached tab and writes the report",
  out="any change on effibit01 or ryzen."),
 dict(key="exploreorder", who="t3-claude", pts=5, after=["exploresafe"],
  title="D108g (Kheira v1.0.7): exploring tries real features first and fast (no app reload before every button)",
  owns=[f"{P}/mission/src/learn/**", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", "bench/explore-score/results/**", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node test && echo accept-ok",
  steps=["Why: Cheng 5 Dec: 'How is 12 ability out of 44 is good? that is less than 50%.' The exploring score on Ryzen after D108, D108d "
         "and D108e (5 Dec 18:25, 15 min): covers 12 of 44, 11 working - skills now work, but coverage did not move: of 109 features in "
         "the seed list only ~22 were tried before time ran out; Satellites, Live Flights, Military Flights, Live Vessels, Street Traffic, "
         "Transit, Rail, Bike Share, Directions, OSM Places, Draw, Import, Scene and more were never reached while time went to app chrome. "
         "Each press reloads the whole app first (objective.ts press(): navigate f.url, wait for ready), ~40 s per feature on a 3D app. "
         + ROW.format(ids="D108") + " Read the D108, D108d, D108e learnings. Find code with Trail: trail skeleton aux/packages/mission/"
         "src/learn/objective.ts, trail ask 'seed list order pending features'.",
         "Order: features that do something in the app (layers and switches, search, item lists, tools, routes) before app chrome (language, "
         "layout, docking, panel size, attribution, help, sign-in or keys, share links); chrome last. Within each group, the seed list's own "
         "order (what the app's files list as its abilities).",
         "Speed: no full reload before each press. After a press: close what it opened (Escape, the same toggle again for a switch, the "
         "panel's close/collapse button) and check the start view is back; reload the app only when that check fails. Replay the panel path "
         "only when the feature's control is not on screen.",
         "Measure on the bench before handing off (allowed for THIS card: ssh ryzen / WSL through bench/explore-score/run-on-ryzen.sh only): "
         "bash bench/explore-score/run-on-ryzen.sh --minutes 15; target at least 60 features tried, at least 25 of 44 covered, at least 20 "
         "working; put the EXPLORE_SCORE line and features-tried count in the card result.",
         "Tests first with a fake app: chrome features are tried after real ones; ten presses in a row with no reload when each is closed "
         "again; a reload happens only after a press the close step cannot undo. " + "Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy."],
  test="a fake app: real features before chrome, no reload between presses that close cleanly, a reload only when the start view does not come back",
  out="the agent's free-roam turn; anything app specific; Kheira's install on Ryzen; effibit01."),
 dict(key="apiway", who="t3-claude", pts=5, after=["exploresafe"],
  title="D108h (Kheira v1.0.7): exploring saves skills that call the app's own tools and data calls, not only clicks",
  owns=[f"{P}/mission/src/learn/**", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", "bench/explore-score/**", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node test && cd bench/explore-score && nice -n 19 node --test && echo accept-ok",
  steps=["Why: Cheng 5 Dec: 'Are there any skills created with api to be used beside clicking? These will ensure more actually activation of "
         "command.' Answer today: none. In the 15-min score (5 Dec 18:25) all 22 saved skills are screen clicks (via screen); 0 via the "
         "app's tools, 0 via kept read operations. Yet the seed pass found the app's own agent tools (63 read, 46 change in the seed list, "
         "e.g. 'Find aircraft', 'Aircraft in area', 'Get aircraft track', 'Get aircraft info', 'Vessels in area', 'Get earthquakes') and "
         "every one ended 'I found no control on the screen that reaches it, and no way to ask the app for it directly': no tool client was "
         "there (the bench's run-explore.mjs never wired one: its D108b result says 'Not wired: app tool calls (tool/read)'), and no data "
         "call was kept as a read operation. " + ROW.format(ids="D108|R116|R117") + " Read the R116 (app tools as first way) and R117 (kept "
         "read operations) learnings. Find code with Trail: trail ask 'tool channel seed mcp tools/list', trail skeleton "
         "aux/packages/mission/src/learn/tool_way.ts, trail callers of the tool client in wire_learn.ts.",
         "THIS CARD MAY use ssh ryzen and Ryzen's WSL through bench/explore-score/run-on-ryzen.sh to measure; never Kheira's install on Ryzen, "
         "never effibit01.",
         "Bench: wire the same tool client and read-operation capture the live explore session uses (wire_learn.ts), so the bench measures "
         "what the product does. Then find why the app's tools were not reached on the God's Eye View copy (the app serves an agent tool "
         "endpoint that only answers local, same-origin requests; check how Kheira's tool client reaches it from the node and from the "
         "page, without naming the app in product code) and fix the generic cause in product code.",
         "Exploring then saves, for each READ tool that answers, a skill whose first way is the tool call (reads run without asking; change "
         "tools ask the owner every run, never called in a test run), and keeps the app's useful data calls seen while exploring as read "
         "operations. A skill made from a tool call is tested by calling it once.",
         "Measure: bash bench/explore-score/run-on-ryzen.sh --minutes 15 --save; target at least 10 skills via tool or read, the tool-backed "
         "abilities counted (find and follow an aircraft, aircraft in an area, aircraft details); put the EXPLORE_SCORE line and the via "
         "counts in the card result.",
         "Tests first with a fake app serving a local tool endpoint (tools/list + tools/call, same-origin only): exploring saves a tool-backed "
         "skill per read tool, asks before any change tool, and a test run calls the read tool once. " + "Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy."],
  test="a fake app with a same-origin tool endpoint: exploring saves one tool-backed skill per read tool and never calls a change tool in a test run",
  out="anything that names God's Eye View in product code; Kheira's install on Ryzen; effibit01."),
 dict(key="agenttokens", who="t3-claude", pts=3, after=["longturn"],
  title="D108i (Kheira v1.0.7): the agent reads page changes, not whole pages; code checks each click, tokens last",
  owns=[f"{P}/agent-runtime/src/**", f"{P}/tools/src/**", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", LEARN],
  accept=f"{F} --filter @trellis/agent-runtime --filter @trellis/tools --filter @trellis/aux-node test && echo accept-ok",
  steps=["Why: the first exploring score with the agent's own turn (5 Dec 22:14, Ryzen, God's Eye View) spent its whole 400,000-token budget "
         "in 27 model calls and about 100 seconds, then stopped: every pane_snapshot (10k-100k tokens of page text) stays in the conversation, "
         "so each new call resends all earlier page views. It saved one skill. The same cost hits long missions (Cheng's Changi aircraft "
         "task). " + ROW.format(ids="R125|D108f") + " Find code with Trail: trail ask 'pane_snapshot result in conversation history', "
         "trail skeleton aux/packages/tools/src/pane.ts.",
         "Cheng 5 Dec 22:4x: 'One suggestion is snapshot and look for changes. Also see if codified it instead of everything relies on the "
         "model thinking.' So: (a) CHANGES, NOT PAGES: the first read of a pane gives the full page view (capped at about 12,000 characters, "
         "with a line saying how much was left out); every later read gives only what changed since the agent's last read of that pane "
         "(lines added, removed, changed, plus title/address), or 'no change'. A full view again only when asked (full: true) or when most "
         "of the page changed. (b) CODE DOES THE ROUTINE WORK: after each pane_act, code (not the model) waits for the page to settle, "
         "compares it with the view before, and returns the change in the act result itself, so the model does not need a separate "
         "pane_snapshot after every click; code notices 'nothing happened' and says so. (c) Older page views in the conversation become one "
         "line each ('page view of <pane> at <time>, replaced by a newer one'); only the newest full view plus later changes are sent.",
         "R125 review note (merged 4e805589): only caps.tool_calls stretches to 3x for an owner's long task; caps.turns and the input-token cap do "
         "not, so a long task can still stop early. Make all three follow the same rule in loop.ts (one place), with a test of a 120-step task "
         "under a profile with a low turns cap.",
         "Tests first: a fake model counting input tokens and a fake page: 30 reads of a 50k-character page that changes a little each time "
         "cost under a tenth of today; a click returns its change without a snapshot call; 'no change' after a click that did nothing; the "
         "agent still answers correctly from base view + changes. Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy."],
  test="a fake model and page: reads return only changes, a click returns its change, 30 reads cost under a tenth of today",
  out="Kheira's install on Ryzen; effibit01; the exploring score bench (the orchestrator measures it)."),
 dict(key="exploresafe2", who="t3-claude", pts=3, after=["apiway"],
  title="D108j (Kheira v1.0.7): exploring puts back every saved setting it changed, including panel and layer state",
  owns=[f"{P}/mission/src/learn/**", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node test && echo accept-ok",
  steps=["Why: after D108e every exploring score still ends with 'FINDING: exploring changed the app's saved settings' on God's Eye View "
         "(local storage keys for collapsed panels and layer state; 5 Dec 18:25 and 22:28 runs). D108e only puts back settings it changed "
         "on purpose (language, layout, theme, size); opening and closing panels and toggling layers also writes saved state. "
         + ROW.format(ids="D108") + " Read the D108e learnings. Find code with Trail: trail ask 'put settings back after exploring'.",
         "At the start of exploring, keep a copy of the site's saved state (local storage, session storage, cookies of that site only); at the "
         "end, and before each skill test run, put it back exactly (keys added are removed, keys changed get their old value). Nothing of "
         "another site is touched. The owner's own values are what is put back, never cleared.",
         "Tests first with a fake app that saves panel and layer state as it is clicked: after exploring, the saved state equals the copy "
         "taken at the start; another site's state is untouched. Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy."],
  test="a fake app saving panel/layer state: after exploring its saved state is exactly the starting copy",
  out="Kheira's install on Ryzen; effibit01; the exploring score bench."),
 dict(key="stepcheck", who="t3-claude", pts=3, after=[],
  title="D109a (Kheira v1.0.8): a mission step is confirmed by what it achieved, not by exact numbers the planner made up",
  owns=[f"{P}/mission/src/runner/steps.ts", f"{P}/mission/src/runner/steps*.test.ts", f"{P}/mission/src/plan/turn.ts", f"{P}/mission/src/plan/turn*.test.ts", f"{P}/mission/src/learn/service.ts", f"{P}/mission/src/learn/look_address_d109a.test.ts", LEARN],
  accept=MTEST,
  steps=["Why: the v1.0.8 gate (Cheng 5 Dec 23:4x: 'The final test of 5 mins to track aircraft leaving changi airport is the gate to stop or continue to improve it and roll out v1.0.8') FAILED on v1.0.7, effibit01, 6 Dec 04:46: plan 0:15, approved 0:15, first step 0:29, then step 2 of 7 paused three times and tracking never started. Read the whole chat: docs/e2e-effibit01/2026-12-06/M1-chat.txt and the M1 rows of docs/e2e-effibit01/2026-12-06/report.md. " + "Step 2 was 'move the view to Changi at lat=1.3500 lon=103.9900 using the app's search or the URL hash'; the "
         "minion did it (search 'Go to Changi SINGAPORE' clicked, the app's panel read 'What's here? SERANGOON, SINGAPORE', the address had "
         "lat=1.3644&lon=103.9915) but confirmDoneWhen (runner/steps.ts wordsOf/confirmDoneWhen) makes every number a MUST word, so "
         "'1.3500' and '103.9900' never matched and the step paused. Find code with Trail: trail skeleton aux/packages/mission/src/runner/steps.ts.",
         "Fix both ends. (a) Planner prompt (plan/turn.ts ~line 147): done_when names what the page SHOWS when done (a place name, a panel "
         "title, a switch ON), never coordinates, ids or values the planner invented; numbers only when the owner gave them. (b) The check: "
         "the page's address (URL) counts as page text; a number in done_when matches a number on the page within a tolerance "
         "(coordinates: same to 1 decimal place, i.e. within 0.1; other numbers: same leading digits) instead of exact text; a done_when "
         "whose names all show (e.g. Changi or Singapore) confirms even when a number differs, with the evidence saying so.",
         "Tests first: the real step 2 done_when from M1-chat.txt against a page with 'What's here? SERANGOON, SINGAPORE' and address "
         "lat=1.3644&lon=103.9915 -> confirmed; a page still showing London -> not confirmed; the planner prompt text forbids invented "
         "coordinates (string test). Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy."],
  test="the real M1 step 2 is confirmed on the real page text; a wrong place is not",
  out="the e2e scripts; Kheira's install on Ryzen; effibit01; runner/run.ts (D109b owns it)."),
 dict(key="steprecover", who="t3-claude", pts=3, after=["stepcheck"],
  title="D109b (Kheira v1.0.8): a stuck mission step tries the advisers' way once by itself before asking the owner",
  owns=[f"{P}/mission/src/runner/run.ts", f"{P}/mission/src/runner/run*.test.ts", f"{P}/mission/src/runner/steps.ts", f"{P}/mission/src/runner/steps*.test.ts", LEARN],
  accept=MTEST,
  steps=["Why: the v1.0.8 gate (Cheng 5 Dec 23:4x: 'The final test of 5 mins to track aircraft leaving changi airport is the gate to stop or continue to improve it and roll out v1.0.8') FAILED on v1.0.7, effibit01, 6 Dec 04:46: plan 0:15, approved 0:15, first step 0:29, then step 2 of 7 paused three times and tracking never started. Read the whole chat: docs/e2e-effibit01/2026-12-06/M1-chat.txt and the M1 rows of docs/e2e-effibit01/2026-12-06/report.md. " + "After the pauses, the missioner and the minion both posted the right way out (4:33 and 5:23: 'the search "
         "route already worked, stop re-proving the URL hash', 'get the aircraft as text from the feed'), but the runner (runner/run.ts "
         "~line 760-790, #pause) only waits for Retry / Skip / Stop; Retry repeats the same try. With no owner the task sat paused and "
         "steps 3-7 never ran. Find code with Trail: trail ask 'pausedQuestion pause retry skip', trail skeleton aux/packages/mission/src/runner/run.ts.",
         "Fix: (a) when a once step is not confirmed, before pausing the runner makes ONE more try that is given what was tried, the page "
         "evidence and any recommendation lines posted for this mission since the step began (missioner or minion), and asks for a "
         "DIFFERENT way; (b) the owner's Retry also passes those; (c) a step whose instruction was clearly done (the try reports success "
         "and the page shows the step's place / panel) but whose check still fails goes on with 'confirmed with doubt: <evidence>' in "
         "chat instead of stopping the whole mission; the owner can still Stop. Never more than one extra try per step (no loops).",
         "Tests first with a fake step port: a step failing its check, then a recommendation line, the extra try receives it and "
         "confirms -> next step runs with no owner reply; a step that fails twice with no success signal still pauses with the same "
         "question; Retry passes the recommendation. Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy."],
  test="a stuck step uses the posted recommendation once and the mission goes on without the owner",
  out="the planner (plan/**); the e2e scripts; Kheira's install on Ryzen; effibit01."),
 dict(key="missionapi", who="t3-claude", pts=3, after=["apiway", "stepcheck"],
  title="D109c (Kheira v1.0.8): mission steps use the app's own commands (find, follow and watch an aircraft by command)",
  owns=[f"{P}/mission/src/runner/run.ts", f"{P}/mission/src/plan/**", f"{P}/mission/src/runner/steps.ts", f"{P}/mission/src/runner/steps*.test.ts", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", LEARN],
  accept=LTEST,
  steps=["Why: the v1.0.8 gate (Cheng 5 Dec 23:4x: 'The final test of 5 mins to track aircraft leaving changi airport is the gate to stop or continue to improve it and roll out v1.0.8') FAILED on v1.0.7, effibit01, 6 Dec 04:46: plan 0:15, approved 0:15, first step 0:29, then step 2 of 7 paused three times and tracking never started. Read the whole chat: docs/e2e-effibit01/2026-12-06/M1-chat.txt and the M1 rows of docs/e2e-effibit01/2026-12-06/report.md. " + "The plan worked the globe by clicks and screenshots (find an aircraft by looking, a 10-min 'track' by "
         "watching the map); the advisers fell back to an outside feed (OpenSky). God's Eye View has its own commands for exactly this "
         "(MCP at /mcp on the app: aircraft_in_area, get_aircraft_info, get_aircraft_track; D108h/apiway saves them as skills). "
         "Read docs/66 and the God's Eye View codemap ~/Obsidian-vaults/note-vault/Apps/Gods-Eye-View.md (MCP tools section). "
         "Find code with Trail: trail ask 'plan prompt skills of the app way_hint', trail ask 'direct way step'.",
         "Fix: (a) the planner is given the app's command skills (name + one line + inputs) and prefers them for a step they fit; a "
         "step carries way_hint 'command:<name>' and the runner's direct way calls it (read-only commands only; a change command still "
         "asks); (b) a watch step ('track for 10 min') can be a repeated read command (get_aircraft_track every every_s seconds) whose "
         "check line is the answer (callsign, position, altitude) instead of a page look; (c) the open lead from D108h: aircraft_in_area "
         "with a place name failed while lat/lon/radius_km answered: when a place-name area fails, retry once with the place's "
         "lat/lon + radius (Changi 1.36,103.99, 30 km).",
         "Tests first with a fake app command set: the Changi objective plans find-by-command then watch-by-command; the watch step "
         "posts a check line from each command answer; a change command is never called without approval. Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy."],
  test="the Changi objective is planned and watched through the app's own commands, read-only",
  out="the e2e scripts; Kheira's install on Ryzen; effibit01; runner/run.ts (D109b owns it)."),
 dict(key="mainpane", who="t3-claude", pts=3, after=[],
  title="D109d (Kheira v1.0.8): a mission step on the main machine (Ryzen) can read and work the owner's attached app tab",
  owns=[f"{P}/aux-node/src/missions.ts", f"{P}/aux-node/src/missions*.test.ts", f"{P}/aux-node/src/fleet.ts", f"{P}/aux-node/src/fleet*.test.ts", f"{P}/pane/src/controller/**", f"{P}/mission/src/runner/steps.ts", f"{P}/mission/src/runner/steps*.test.ts", LEARN],
  accept=LTEST,
  steps=["Why: Cheng 6 Dec 07:2x: 'Check on ryzen again and do test again on ryzen since the skills are there'. The Changi mission run on "
         "Ryzen (v1.0.7, the main machine, God's Eye View attached by the owner through the Edge add-on, listed by "
         "/mission/api/minion-panes?node=overlord as source browser_ext, opened_by owner) planned fine (0:16) and was approved (0:17), "
         "but step 1 never got going: the task (on n-local) said 'pane_snapshot and pane_act both return held by another errors, pane list "
         "is empty'. On effibit01 the same mission reached the tab in 0:29. Read docs/e2e-effibit01/2026-12-06/M1-chat-ryzen.txt. "
         "Find code with Trail: trail ask 'overlord local mission runner pane toolset', and read the learnings "
         "'The overlord builds the mission runner for steps assigned to the main machine' and 'Overlord agents get the pane toolset'. "
         "The 'held by' text is in pane/src/controller/pane.ts ~331 and act.ts ~355/~766.",
         "Find the cause first and write it in the learning (which lease holder, why pane_list is empty for n-local while the overlord "
         "page lists the tab). Fix so a step assigned to the main machine sees the owner's attached tabs in pane_list and can snapshot "
         "and act on them under the same rules as a minion (approval where a minion needs one); a tab really held by the owner (Take "
         "over) still refuses, with a message naming the owner.",
         "Tests first: a main-machine step with an owner-attached browser_ext pane lists it, snapshots it and acts on it; the same "
         'pane under an owner take-over refuses. Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy.'],
  test="a Ryzen mission step reads and works the owner's attached God's Eye View tab",
  out="the e2e scripts; Kheira's install on Ryzen; effibit01; runner/run.ts (D109b owns it)."),
 dict(key="share1", who="t3-claude", pts=3, after=[],
  title='R134 SHARE-1 (Kheira v1.0.8): a learned skill gets an identity and travels as a package (origin-relative, validated)',
  owns=[f"{P}/mission/src/learn/share_pack.ts", f"{P}/mission/src/learn/share_pack*.test.ts", f"{P}/mission/src/learn/types.ts", f"{P}/mission/src/learn/skillfile.ts", f"{P}/mission/src/learn/skillfile*.test.ts", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/skills test && echo accept-ok",
  steps=['Why: Cheng 6 Dec: \'From the agent chat, i will ask the agent to "use source code" to load the code repo and use it to create skill and API. So the API anything skill need to be installed onto the Kheira agents. This is the new capability for v1.0.8\' and \'yes allow sharing onto kheira, one one machine learn every agent get it as well to be buid in V1.0.8\'. The design is docs/design/2026-12-06-r134-use-source-code.md (read it whole first; it names the files, the checked facts and the assumptions A1-A6 you must verify). Find code with Trail: trail ask \'<plain words>\', trail skeleton <file>, trail callers <symbol>. Your part: design section 1.3, 1.4 and card 1 of section 7.', 'Build share_pack.ts: uid, app key (not origin), content_sha, made_on/made_by fields (optional in types.ts, read/written by skillfile.ts), pack the skill folder origin-relative (cap 256 KB, never recordings/screenshots/bodies), unpack with the target origin, validate again (ownOriginCheck + validateAppOp) and refuse off-site or oversize.', 'Tests first. Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy.'],
  test='pack/unpack round trip; origin rewrite; off-site and oversize refused',
  out="the e2e scripts; Kheira's install on Ryzen; effibit01 (the orchestrator runs the live tests)."),
 dict(key="share2", who="t3-claude", pts=3, after=['share1'],
  title='R134 SHARE-2 (Kheira v1.0.8): the overlord syncs learned skills to every machine (list/get/install/remove)',
  owns=[f"{P}/skills/src/adopt.ts", f"{P}/skills/src/adopt*.test.ts", f"{P}/aux-node/src/wire_changes_minion.ts", f"{P}/mission/src/plan/skills_remote.ts", f"{P}/mission/src/plan/skills_remote*.test.ts", f"{P}/mission/src/plan/skills_sync.ts", f"{P}/mission/src/plan/skills_sync*.test.ts", f"{P}/aux-node/src/wire_ui_overlord.ts", f"{P}/aux-node/src/wire_ui_minion.ts", f"{P}/aux-node/src/wire_ui_*.test.ts", LEARN],
  accept=LTEST,
  steps=["REUSE (R135): Hermes tools/skills_sync.py rule set of sync_skills/_install_new_skill/_update_existing_skill (new -> install + record origin hash; changed upstream and local still equals origin hash -> update; local changed -> skip and report; owner-deleted never re-added via _read_suppressed_names = tombstones); skills_hub.py HubLockFile.record_install fields as the realm index row (source, identifier, trust_level, scan_verdict, content_hash, install_path, files, installed_at, updated_at) and append_audit_log as the ledger event shape; skills_hub_install.py hub_install_lock (one install at a time). Kheira's own skills/src/adopt.ts createSkillAdopter (+ gate.ts runT1Gate): install through it or retire it in this card, never a third install path. Port the case lists of Hermes tests/tools/test_skills_sync.py and test_skills_hub_lock_file.py. From SHARE-1 review (share_pack.ts madeFields ~283): every pack call you add passes madeOn AND madeBy, else a skill changed here keeps the other machine's made_by; add a test.", 'Why: Cheng 6 Dec: \'From the agent chat, i will ask the agent to "use source code" to load the code repo and use it to create skill and API. So the API anything skill need to be installed onto the Kheira agents. This is the new capability for v1.0.8\' and \'yes allow sharing onto kheira, one one machine learn every agent get it as well to be buid in V1.0.8\'. The design is docs/design/2026-12-06-r134-use-source-code.md (read it whole first; it names the files, the checked facts and the assumptions A1-A6 you must verify). Find code with Trail: trail ask \'<plain words>\', trail skeleton <file>, trail callers <symbol>. Your part: design section 1.2, 1.6, 1.7 and card 2 of section 7.', 'Extend skills_op with list/get/install/remove over the existing channel (no new fleet kind); skills_sync.ts on the overlord polls every 60 s and on each (re)connect, keeps the realm copy, installs on itself and every other machine, writes tombstones; loops prevented (made_on stays the source); a switch skills.share (default on) stops it. Measure the package size over the channel (assumption A1) and chunk if needed.', 'Tests first. Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy.'],
  test='fake two-minion test: learn on A appears on B; tombstone wins over an older copy; overlord away then back',
  out="the e2e scripts; Kheira's install on Ryzen; effibit01 (the orchestrator runs the live tests)."),
 dict(key="share3", who="t3-claude", pts=3, after=["share2", "apiway"],
  title="R134 SHARE-3 (Kheira v1.0.8): each machine tests an arriving skill, keeps its own 'works here'; Delete asks scope",
  owns=[f"{P}/skills/src/scan.ts", f"{P}/skills/src/scan*.test.ts", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/mission/src/learn/http.ts", f"{P}/mission/src/learn/http*.test.ts", f"{P}/mission/static/learn.mjs", f"{P}/mission/static/learn*.css", f"{P}/mission/static/*.test.mjs", LEARN],
  accept=LTEST,
  steps=["From SHARE-2 review (verified): a realm tombstone is only written when a machine reports scope 'all', and nothing but tests calls nodeSkillShare().forget(folder, 'all'): your Delete route (DELETE ?scope=all|here) MUST call nodeSkillShare().forget(folder, scope) so 'remove from every machine' really removes it everywhere and it never comes back; test it end to end.", "REUSE (R135): Hermes tools/skills_hub_install.py install_from_quarantine (stage in a quarantine dir, scan, then one move; never a half folder), uninstall_skill (refuse to remove what the record does not list), check_for_skill_updates; skills_guard.py Finding/ScanResult/INSTALL_POLICY/_determine_verdict/should_allow_install/format_scan_report ported as skills/src/scan.ts scanPackage(files, trust) beside scanText (realm machine = trusted: dangerous -> refuse, caution -> allow + note), only the rule groups that fit text+JSON skills (injection, exfiltration, obfuscation, credential_exposure, network, traversal, structural); skill_lock.py is_locked_skill (a pinned local skill is never replaced by a shared one); skills_sync_bundled_ops.py diff_bundled_skill for the 'kept local version' detail; skill_usage.py record_installed. Refusal reasons come from findings. Port cases from test_skills_hub_install_isolation.py and test_skill_lock.py.", 'Why: Cheng 6 Dec: \'From the agent chat, i will ask the agent to "use source code" to load the code repo and use it to create skill and API. So the API anything skill need to be installed onto the Kheira agents. This is the new capability for v1.0.8\' and \'yes allow sharing onto kheira, one one machine learn every agent get it as well to be buid in V1.0.8\'. The design is docs/design/2026-12-06-r134-use-source-code.md (read it whole first; it names the files, the checked facts and the assumptions A1-A6 you must verify). Find code with Trail: trail ask \'<plain words>\', trail skeleton <file>, trail callers <symbol>. Your part: design section 1.4, 1.5, 1.6 and card 3 of section 7.', "Arrival test run (read commands, address and click skills; change commands never auto-run), dormant until the app opens on this machine, status back in the list answer (works_on), conflict rule 1.4 (never replace a copy working here with one that fails here), DELETE ?scope=all|here and the plain question on the skills page, 'made on <machine>' and 'from code' shown.", 'Tests first. Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy.'],
  test='per-machine status; conflict keeps the local working copy; delete here vs everywhere',
  out="the e2e scripts; Kheira's install on Ryzen; effibit01 (the orchestrator runs the live tests)."),
 dict(key="share4", who="t3-claude", pts=3, after=['share3'],
  title='R134 SHARE-4 (Kheira v1.0.8): the share test bench SH1-SH11 (Ryzen <-> effibit01)',
  owns=["bench/share-test/**", LEARN],
  accept=f"bash bench/share-test/run.sh --dry-run && echo accept-ok",
  steps=["REUSE (R135): SH9 inputs include Hermes' own bad-package cases (symlink, path traversal, redirect, oversize) from tests/tools/test_skills_hub_redirect_guard.py and test_skills_hub_install_isolation.py.", 'Why: Cheng 6 Dec: \'From the agent chat, i will ask the agent to "use source code" to load the code repo and use it to create skill and API. So the API anything skill need to be installed onto the Kheira agents. This is the new capability for v1.0.8\' and \'yes allow sharing onto kheira, one one machine learn every agent get it as well to be buid in V1.0.8\'. The design is docs/design/2026-12-06-r134-use-source-code.md (read it whole first; it names the files, the checked facts and the assumptions A1-A6 you must verify). Find code with Trail: trail ask \'<plain words>\', trail skeleton <file>, trail callers <symbol>. Your part: design section 6.2 and card 4 of section 7.', 'Write bench/share-test/run.sh (+ helpers) for SH1-SH11 with --dry-run that prints every route it would call; last line SHARE_TEST pass=N/M. Do NOT run it against effibit01 or Ryzen yourself: the orchestrator runs it live (owner permission). Fixture skills only, never a real key.', 'Tests first. Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy.'],
  test='dry run lists the calls of SH1-SH11; unit-check the helpers locally',
  out="the e2e scripts; Kheira's install on Ryzen; effibit01 (the orchestrator runs the live tests)."),
dict(key="share5", who="t3-claude", pts=2, after=['share4'],
  title='R134 SHARE-5 (Kheira v1.0.8): the share test bench runs live with what the product already does (no test hooks)',
  owns=["bench/share-test/**", LEARN],
  accept=f"bash bench/share-test/run.sh --dry-run && echo accept-ok",
  steps=["Why: SHARE-4 (merged) needs bench-only hooks (hookSave/hookApp/hookRestart/hookPause/hookInject/hookLedger) that the product does not have, so a live run SKIPS all 11 cases and proves nothing. v1.0.8 is the last build (Cheng 6 Dec: 'No more new build after this version, i need a working one asap for demo'), so no product changes: make the live path use only what the installed product already does.",
    "Seed with REAL learned skills: pick an existing learned skill on the sending machine via the existing learn list routes (Ryzen will have skills from 5 baseline explore runs); if none on effibit01, start one short explore there through the existing explore route and use what it saves.",
    "SH7/SH8 restart and away: stop/start the node service over ssh (read how in /home/ngom/trellis-demo/*.sh: ryzen overlord, effibit01 minion); never reboot a machine.",
    "SH9 bad packages: write each fixture bad package into the receiving machine's share inbox folder over ssh (find the folder in skills_sync.ts / wire_changes_minion.ts) and read the outcome from the existing share/list routes or the folder.",
    "SH4/SH5/SH11 use the app tabs already attached (God's Eye View, Example Domain); never open the owner's Edge profile.",
    "Also fix the SHARE-4 review notes: README bad-package count (11), stale header reference in share-lib.mjs, default --wait-min 3.",
    "Target: at least 9 of 11 cases runnable live (dry run says which way each uses); any case still not runnable is named with why. Keep --dry-run and the fake-realm tests green.",
    "Reuse first (Hermes tools/, pi packages, trail ask), commit trailer Reuse: ... as for every v1.0.8 card."],
  test='dry run shows a live way (no hook) for >=9 cases; fake-realm tests pass',
  out="product code (aux/**); Kheira's install; the orchestrator runs the live test after install."),
dict(key="src5", who="t3-claude", pts=2, after=['src4'],
  title='R134 SRC-5 (Kheira v1.0.8): "use source code" saves every app command it finds and logs its steps',
  owns=[f"{P}/mission/src/learn/source/**", f"{P}/aux-node/src/wire_source_chat.ts", f"{P}/aux-node/src/wire_source_chat*.test.ts", "bench/source-score/**", LEARN],
  accept=MTEST,
  steps=['Also from the SRC-4 review (bench fixes): SC4 must search the planted canary secret in the skills folder, ledger and chat BEFORE resetSkills() wipes them (today it only checks the final report), and SOURCE_TOKENS must say measured=false when the host makes no model call.', "Why: SRC-4 bench on Ryzen (6 Dec, bench/source-score/results/2026-12-06-094e99d2dd.json): SC1 covers 16 of 44, working 16, 26 skills in 50 s; about 13 commands God's Eye View declares were found but not saved as skills, and 'Show in gods eye view' matched no ability. v1.0.8 is the last build: fix, no new features.",
    "1) Find why those commands were dropped (read SC1 'missed' and the facts SRC-1 pulls from the GEV code) and save every declared command as a skill with its own test run; never drop a command silently: list any left out with why on the review card.",
    "2) aux-node/src/wire_source_chat.ts createNodeSourceChat passes no audit/say, so a real node writes no source_* ledger events: pass them, so the owner sees progress lines and the run is on the record; add a test.",
    "3) Re-run the source bench ONCE on Ryzen (bash bench/source-score/run-on-ryzen.sh --save, about 5 min) and commit the result; hand off with the numbers as they are, no tuning loops.",
    "Reuse first (Hermes tools/, pi packages, trail ask), commit trailer Reuse: ... as for every v1.0.8 card."],
  test='unit tests for the dropped-command path and the audit wiring; one Ryzen source-bench run',
  out="exploring code; effibit01; Kheira's install."),
 dict(key="src1", who="t3-agy", pts=3, after=[],
  title="R134 SRC-1 (Kheira v1.0.8): read an app's code folder safely and pull out facts (commands, address keys, routes)",
  owns=[f"{P}/mission/src/learn/source/**", LEARN],
  accept=MTEST,
  steps=['Why: Cheng 6 Dec: \'From the agent chat, i will ask the agent to "use source code" to load the code repo and use it to create skill and API. So the API anything skill need to be installed onto the Kheira agents. This is the new capability for v1.0.8\' and \'yes allow sharing onto kheira, one one machine learn every agent get it as well to be buid in V1.0.8\'. The design is docs/design/2026-12-06-r134-use-source-code.md (read it whole first; it names the files, the checked facts and the assumptions A1-A6 you must verify). Find code with Trail: trail ask \'<plain words>\', trail skeleton <file>, trail callers <symbol>. Your part: design section 3.1-3.3 and card 5 of section 7.', 'Build learn/source/intake.ts, extract.ts, facts.ts: walk a local folder (no git, no symlinks out), skip and never-open lists, caps (20 000 files, 200 MB, 10 min) that stop with a plain reason, binary check, .env.example key names only, everything through learn/redact.ts; extractors E1-E7 by plain code, no model. Nothing from the repo is ever run (no spawn).', 'Tests first. Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy.'],
  test='fixtures: deny list never opened, caps stop cleanly, E1-E7 facts from small fake repos, no child process',
  out="the e2e scripts; Kheira's install on Ryzen; effibit01 (the orchestrator runs the live tests)."),
 dict(key="src2", who="t3-claude", pts=3, after=['src1', 'apiway'],
  title='R134 SRC-2 (Kheira v1.0.8): code facts become skills (command, address, read op), each test-run on the live app',
  owns=[f"{P}/mission/src/learn/source/**", f"{P}/mission/src/learn/tool_way.ts", LEARN],
  accept=MTEST,
  steps=["REUSE (R135): pi-schema compile / CoercingValidator for tool inputs from inputSchema (as tools/src/registry.ts ~152 does; confirm with one test that it accepts a plain MCP JSON Schema), Hermes tools/mcp_tool_schema.py + tools/schema_sanitizer.py for odd server schemas, D108h tryTool/keepExploredReads (aux-node/src/wire_learn.ts), learn/ops_verify.ts verifyAll, LearnOpsService propose. No new schema validator or input filler: new code only for the fact -> skill mapping. Also from R135 for SRC-1's reader: run Hermes tools/threat_patterns.py scan_for_threats(scope='context') rules (ported) over README/docs text and descriptions before a fact is kept.", 'Why: Cheng 6 Dec: \'From the agent chat, i will ask the agent to "use source code" to load the code repo and use it to create skill and API. So the API anything skill need to be installed onto the Kheira agents. This is the new capability for v1.0.8\' and \'yes allow sharing onto kheira, one one machine learn every agent get it as well to be buid in V1.0.8\'. The design is docs/design/2026-12-06-r134-use-source-code.md (read it whole first; it names the files, the checked facts and the assumptions A1-A6 you must verify). Find code with Trail: trail ask \'<plain words>\', trail skeleton <file>, trail callers <symbol>. Your part: design section 3.4, 3.5, 4 and card 6 of section 7.', "make.ts: read command -> tool skill (D108h shape), change command -> asks every run, never called while learning; address keys -> vocab + direct-way skills; GET routes -> AppOp candidates through the ops review; one test run each (tryTool, applyDirect, verifyAll) with evidence files of field names only; 'needs the app's <service> key' when a requires key is missing; merge with explored skills by objective (one skill per objective). ALSO FIX (SRC-1 review note, verified): redactSourceText (learn/source/facts.ts ~165, TOKEN_CANDIDATE_RE -> redact.ts secretText vendor-key rule with no digit requirement) replaces ordinary names that start with sk/pk/rk/gho...: 'skipWhitespaceTokens' and tool name 'skyline_forecast_tool' come out as [REDACTED], so E1 command facts lose their names. Never redact a tool/command name or identifier; only redact a token that also looks random (has digits and mixed case, or matches a known key format); test both cases.", 'Tests first. Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy.'],
  test='fake app: read skills work, change skill untested and asking, address skill checked, merge without duplicates',
  out="the e2e scripts; Kheira's install on Ryzen; effibit01 (the orchestrator runs the live tests)."),
 dict(key="src3", who="t3-claude", pts=3, after=['src2', 'share3'],
  title="R134 SRC-3 (Kheira v1.0.8): 'use source code <folder>' in Agent Chat: approval, progress, review card, shared",
  owns=[f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_source_chat.ts", f"{P}/aux-node/src/wire_ui_overlord.ts", f"{P}/aux-node/src/wire_ui_minion.ts", f"{P}/aux-node/src/wire_source_chat*.test.ts", f"{P}/mission/src/assist/source_chat.ts", f"{P}/mission/src/assist/source_chat*.test.ts", f"{P}/mission/src/assist/explore_chat.ts", f"{P}/mission/src/assist/index.ts", f"{P}/mission/src/learn/params.ts", f"{P}/mission/src/learn/params*.test.ts", LEARN],
  accept=LTEST,
  steps=["REUSE (R135): Kheira assist/explore_chat.ts matchExplore + approval card (D73) and the LearnOpsService review card: one matcher pattern, one card pattern, no second copy; Hermes skills_guard.py format_scan_report wording for 'why dropped' rows. Hermes has no chat flow to copy; say so in the learning.", 'Why: Cheng 6 Dec: \'From the agent chat, i will ask the agent to "use source code" to load the code repo and use it to create skill and API. So the API anything skill need to be installed onto the Kheira agents. This is the new capability for v1.0.8\' and \'yes allow sharing onto kheira, one one machine learn every agent get it as well to be buid in V1.0.8\'. The design is docs/design/2026-12-06-r134-use-source-code.md (read it whole first; it names the files, the checked facts and the assumptions A1-A6 you must verify). Find code with Trail: trail ask \'<plain words>\', trail skeleton <file>, trail callers <symbol>. Your part: design section 2, 5 and card 7 of section 7.', 'matchSource beside matchExplore (code matches the words, not the model), which app (the pane looked at / the only one / ask), one approval card with the plain numbers, progress lines, /stop, the Keep/Drop/Rename review card, Save -> this machine then sharing; the planner card lists command skills first marked (command).', 'Tests first. Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy.'],
  test='chat words start it only after approval; review card rows; saved skills are shared',
  out="the e2e scripts; Kheira's install on Ryzen; effibit01 (the orchestrator runs the live tests)."),
 dict(key="src4", who="t3-claude", pts=3, after=['src3'],
  title="R134 SRC-4 (Kheira v1.0.8): the source test bench SC1-SC13 on Ryzen against God's Eye View",
  owns=["bench/source-score/**", LEARN],
  accept=f"bash bench/source-score/run-on-ryzen.sh --dry-run && echo accept-ok",
  steps=['REUSE (R135): bench/explore-score/score-lib.mjs + run-on-ryzen.sh pattern; SC4/SC11 fixtures include Hermes tests/tools/test_skills_guard.py and test_threat_patterns.py cases (secret files, injection strings), not only new ones.', 'Why: Cheng 6 Dec: \'From the agent chat, i will ask the agent to "use source code" to load the code repo and use it to create skill and API. So the API anything skill need to be installed onto the Kheira agents. This is the new capability for v1.0.8\' and \'yes allow sharing onto kheira, one one machine learn every agent get it as well to be buid in V1.0.8\'. The design is docs/design/2026-12-06-r134-use-source-code.md (read it whole first; it names the files, the checked facts and the assumptions A1-A6 you must verify). Find code with Trail: trail ask \'<plain words>\', trail skeleton <file>, trail callers <symbol>. Your part: design section 6.1 and card 8 of section 7.', 'Write bench/source-score/run-on-ryzen.sh (same copy-and-WSL pattern and one-at-a-time lock as bench/explore-score/run-on-ryzen.sh, heartbeat line in .sf/stderr.log) for SC1-SC13, fixtures built by the script (canary keys only), last lines SOURCE_SCORE covers=X working=Y and SOURCE_TOKENS used=N; --dry-run prints every call. Run it once on Ryzen (Cheng allowed Ryzen tests) and commit the result file.', 'Tests first. Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy.'],
  test='SC1-SC13 run on Ryzen; SOURCE_SCORE line',
  out="the e2e scripts; Kheira's install on Ryzen; effibit01 (the orchestrator runs the live tests)."),
 dict(key="explorememo", who="t3-claude", pts=3, after=["apiway", "exploreorder"],
  title="D110a (Kheira v1.0.8): exploring is a skill that improves itself after every run and continues where it stopped",
  owns=[f"{P}/skills/src/curator.ts", f"{P}/skills/src/usage.ts", f"{P}/skills/src/curator*.test.ts", f"{P}/agent-runtime/src/review.ts", f"{P}/agent-runtime/src/review*.test.ts", f"{P}/mission/src/learn/**", f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/mission/src/assist/explore_chat.ts", f"{P}/mission/src/assist/explore_chat*.test.ts", "bench/explore-score/**", LEARN],
  accept=f"{F} --filter @trellis/mission --filter @trellis/aux-node --filter @trellis/skills --filter @trellis/agent-runtime test && echo accept-ok",
  steps=['Owner limit (Cheng 6 Dec, saw exploring still running and expected it stopped): on Ryzen run AT MOST two scored explore runs for this card (one first run, one second run that must continue from the first), 15 minutes each, then hand off with the numbers as they are. No tuning loops; the 5 baseline runs after install are the real measure.', "Also (owner accepted D108g at working 15 of 20, 6 Dec): the next exploring run must retry and repair the skills that failed their test run (switches for Live Flights, Live Vessels, Street Traffic; 'Expand Radio section', 'Off LIVE FLIGHTS', 'Open AI chat'), and the score file must record an exact features-tried count (not estimated from the closing message).", "Also (D108j review note, verified): only exploring started through explorePort.start (the chat path) takes a copy of the app's saved settings first; an explore session the agent starts itself (app_learn start with an explore hint, aux-node/src/wire_learn.ts startWatch ~1540, R108 path) takes no copy, so endWatchNow restores nothing for it; and a keep() that fails at start (pane not on the app yet) is cached as done. Since your self-improving exploring runs both ways, make every explore start take the copy (retry the keep once the pane is on the app) and restore it at the end; add a test for the agent-started path.", "Why: Cheng 6 Dec: 'After the first exploring and if were to do again, can there be logic to continue from where it left off to find new skills and not repeat the same process to rediscover the same skill again. Use other techniques from the first try. Some memory.' and then: 'actually, the exploring is a skill and like hermes skill it self improving after every run if we had build it right'. So: exploring itself becomes a SKILL that improves after every run, the Hermes way, not a fixed routine plus a side file. Today (read with Trail first: trail ask 'explore known skills already covered seed coverage'): exploreObjectives (learn/objective.ts) skips a feature a WORKING saved skill covers (D108), the coverage report (learn/coverage.ts, R121) lists covered / failed / not_reached, but nothing of a run is kept and the method (which way first, what to skip, timeouts) is hard-coded.", "REUSE FIRST (owner rule): this is Hermes' own self-improving skill loop. Read and port: agent/background_review.py (after a turn, a review pass decides what to save or patch), tools/skill_manager_tool.py (skill_manage create/patch with validation), tools/skill_usage.py (.usage.json sidecar, use counts, is_agent_created), agent/curator.py (lifecycle, run report), tools/skill_ledger.py (rollback_entry). Kheira already ported pieces: skills/src/curator.ts, skills/src/usage.ts, agent-runtime/src/review.ts ('like Hermes background_review.py'), learn/repair.ts (D97). Extend those; do not build a second store or a second review loop.", "Build: (1) one 'explore-<app key>' skill per app (SKILL.md in the app's skills folder, same format as other skills, origin-relative like R134 SHARE-1 so sharing carries it): its body is the app's exploring method in plain steps (which ways work here, in what order: app command > data read > address > click > agent turn; which controls to skip, e.g. settings/key buttons; waits and timeouts that worked) and references/journal.json = per seed item / feature: last outcome (covered by <skill> / failed: <reason> / not_reached / left alone: <why>), ways tried + when, run count. (2) Exploring READS that skill first and follows it: starts with not_reached, then failed items by a way not yet tried, then new features; never re-tries a failed item the same way unless the app changed (version/build id or the feature's text) or 7 days passed; skips covered items unless their skill's test now fails; items failed every way twice are 'gave up' until the owner says 'explore again from scratch'. (3) After every run a review step (the ported background_review) PATCHES the explore skill: method lines that helped are kept/raised, ones that wasted presses are lowered or dropped, new skip rules added, with a ledger entry and one-step rollback; the skill's version goes up. (4) Closing chat line: 'Continued from last time: N new skills, M tried a new way, K skipped as already known, J still left; the exploring method was updated (what changed)'.", "Also (D108h review note, verified in the score result): the test run of 'Aircraft in area' hit the tool client's 6 s timeout although the same call answered while exploring; let the explore skill learn a per-command timeout (start at the time it took while exploring x2, cap 30 s) instead of a fixed 6 s.", "Tests first with a fake app: run 1 covers A, fails B by click, does not reach C; the review patches the explore skill; run 2 starts with C, tries B by another way, never re-runs A or B-by-click, and the closing line counts it; a changed app version re-opens B-by-click; rollback restores the previous method; 'from scratch' clears the journal. Then on Ryzen with the score bench: two 15-min runs back to back on the same God's Eye View copy (keep the skill between them); write both EXPLORE_SCORE lines; run 2 must add abilities (covers2 > covers1) and spend 0 presses on items run 1 covered. Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy."],
  test="a second exploring run continues from the journal: new skills, new ways for failed items, nothing re-done",
  out="Kheira's install on Ryzen; effibit01."),
 dict(key="advicewire", who="t3-claude", pts=2, after=["steprecover"],
  title="D109e (Kheira v1.0.8): the stuck-step retry really gets the advisers' lines on a live machine (wire StepPort.advice)",
  owns=[f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn*.test.ts", f"{P}/aux-node/src/missions.ts", f"{P}/aux-node/src/missions*.test.ts", LEARN],
  accept=LTEST,
  steps=["Why: D109b (merged) lets a stuck mission step try once more with the advisers' recommendation lines, through StepPort.advice (mission/src/runner/steps.ts ~114, used by stuckLines ~428). Its review found (verified): the live port aux-node/src/wire_learn.ts nodeStepPort (~2206) has NO advice(), so on a real node the extra try never sees the missioner/minion 'recommendation' lines that unstuck the Changi mission on 6 Dec (docs/e2e-effibit01/2026-12-06/M1-chat.txt: 4:33 and 5:23 recommendation lines). This is the last piece for the Changi gate re-run of v1.0.8 (the owner's demo build; no new features, only this wiring).", "Fix: implement nodeStepPort().advice({mission_id, task_id, since_ms}) returning the mission's recommendation lines (kind recommendation / mission_recommendation, from missioner or minion) posted since since_ms, newest last, at most 5, each cut to 300 chars, read from where the mission chat lines are stored on this node (find with Trail: trail ask 'mission chat lines recommendation read', trail callers stuckLines). Works on a minion and on the main machine (D109d). Read only; never posts.", 'REUSE: use the existing mission chat reader; no new store. Tests first: a fake mission with two recommendation lines after since_ms and one before -> advice returns the two; none -> empty; the D109b extra try receives them end to end through nodeStepPort. Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy.'],
  test="on a live node the retry of a stuck step receives the mission's recommendation lines",
  out="the planner; the e2e scripts; Kheira's install on Ryzen; effibit01."),
 dict(key="scorefix", who="t3-claude", pts=3, after=["apiway"],
  title="D108k (Kheira v1.0.7): the exploring score files app-command skills under the right ability and test-runs them",
  owns=["bench/explore-score/**", LEARN],
  accept="cd bench/explore-score && nice -n 19 node --test && echo accept-ok",
  steps=["Why: Cheng 5 Dec 23:3x approved ('Yes, fix it now in v1.0.7'). In results/2026-12-05-f0e32a87c7.json the scorer files the new "
         "app-command skills wrongly and never counts them working: 'Find aircraft' -> C2 (zoom), 'Get aircraft info' and 'Get aircraft "
         "track' -> C6, 'Get recent launches' -> C3, each a 1-word match with working false, steps 0; 'Get traffic flow' unmatched. They "
         "belong to C9/C8, C10, C11, C16, C23. " + ROW.format(ids="D108b|D108h") + " Find code with Trail: trail skeleton "
         "bench/explore-score/score-lib.mjs, trail ask 'matchAbility placements working'.",
         "Placement: match an ability on the skill's whole text (name, description, the app command's name and description, its inputs), "
         "not the name alone. The answer key (answer-key.json, docs/66) is FROZEN: do not add words to it to make skills fit.",
         "Working: a skill whose first way is an app command or a kept read is test-run by calling it once (read-only commands only; never a "
         "change command); it counts as working only if the call returns data that meets the ability's 'done' text (e.g. 'data returned', "
         "'card text shows From and To' -> the answer has origin and destination). Click skills keep today's test run.",
         "Tests first, with the real f0e32a87c7 result as a fixture: the five skills above land on C9/C8, C10, C11, C16, C23; a command "
         "skill whose call fails or returns nothing is covered but not working; the answer key file is unchanged (hash test). "
         "Do NOT run the 15-min score: the orchestrator runs it after merge. " + "Run tests on Ryzen, never as suites on this box (it overloads): commit, then bash /home/ngom/trellis-demo/ryzen-test.sh . <packages> (go for core); locally at most one single test file at a time, prefixed with /home/ngom/.local/bin/heavy."],
  test="the f0e32a87c7 result re-scored: command skills land on the right abilities; working only when the call returns data",
  out="the answer key; product code under aux/; Kheira's install on Ryzen; effibit01."),
]


# a static page test (mission/static/*.test.mjs) runs through a bridge file in mission/src/ui/: a card that owns one owns the bridges too
for _c in CARDS:
    if any(o.startswith(f"{P}/mission/static/") and (o.endswith(".test.mjs") or o.endswith("/**")) for o in _c["owns"]) and f"{P}/mission/src/ui/**" not in _c["owns"] and f"{P}/mission/src/**" not in _c["owns"]:
        _c["owns"].insert(len(_c["owns"]) - 1, f"{P}/mission/src/ui/**")

# v1.0.7: tests run on Ryzen via ryzen-test.sh / kheira-accept (allowed); nothing else touches Ryzen or effibit01
TAIL7 = ("Do NOT connect to effibit01. Ryzen: only through /home/ngom/trellis-demo/ryzen-test.sh (tests) unless a step says more; never Kheira's own install there.\n"
         "Commit after each step.")


def body(c):
    head = [f"repo: {REPO}", "owns: " + ", ".join(c["owns"]), "accept: " + c["accept"]]
    steps = "\n".join(f"{i}. {s}" for i, s in enumerate(c["steps"], 1))
    after = ("This card starts after: " + ", ".join(c["after"]) + " (merged first; build on main as it is then).\n\n" if c["after"] else "")
    brief = ('Approved Kheira batch v1.0.3 (Cheng 3 Dec: "go"). '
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
                            "Blocked: waits for the v1.0.4 card(s) " + ", ".join(f"{k} ({ids.get(k, '?')})" for k in c["after"]) +
                            " to merge first (they edit the same files). Unblock after their merge."], capture_output=True)
        s = subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "notify-subscribe", "--platform", "telegram",
                            "--chat-id=" + os.environ["KHEIRA_TG_CHAT"], "--thread-id", "27249", "--user-id", os.environ["KHEIRA_TG_USER"], "--chat-type", "group",
                            "--delivery-mode", "notify+wake", tid], capture_output=True).returncode
        print(c["key"], tid, c["who"], "blocked" if c["after"] else "ready", "sub", s)
    if not CREATE:
        print(f"{len(CARDS)} cards; every body parsed (owns, accept, repo) - dry run only, nothing created")


if __name__ == "__main__":
    main()
