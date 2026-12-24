# v0.11.1 plan (fixes only)

Cheng 30 Nov: "Start v0.11.1". Items: D42-D51, R78, R79, R80 (13 rows marked "asked (v0.11.1)" in CHANGELOG.md).
Not in this batch: R76, R77, R81 (v0.11.2).
Cards: scripts/v0111_cards.py (10 cards, all t3-claude). Line numbers are from main at c91f65f6.

## Where each defect lives

| Item | Current state (file:line) | Card |
|---|---|---|
| D42 (1) | Agent gives up after ~3 min: `auxiliary/packages/agent-runtime/src/pane-host.ts:31` sets `act: 185_000`, but the machine waits up to 15 min (`APPROVAL_HOLD_MS`, `auxiliary/packages/pane/src/controller/act.ts:40`). | aptime |
| D42 (2) | The minion's Stop does not close approvals. `auxiliary/packages/aux-node/src/minion_pages.ts:370-376` hooks `/ops/stop` but says "nothing on this server answers POST /ops/stop yet". `AgentControl.stopAll` (`aux-node/src/agent_control.ts:60`) is ready but nothing triggers it. | aptime |
| D42 (3) | Core app.act requests expire after 120 s (`core/internal/broker/appact.go:18` `appActTTL`; `act.ts:35` `APPROVAL_WAIT_MS`). After that, the overlord's Approve is refused, and the card shows `HELD_NOTE` (`act.ts:42`). | aptime |
| D43 | The Learn API review card is cramped: `auxiliary/packages/mission/static/learn.css:73-74` (`max-height: min(360px, 65vh); overflow: auto`), and the Save button is built inside the scroll at `learn.mjs:383`. Faint text uses `var(--muted)` (`learn.css:94,107,178,211,317,368`) and `opacity: 0.62` (`learn.css:268`). Screenshot: `/home/ngom/fleet-workspaces/trellis-harness/docs/ux/v0115/build/r75-9-overlord-review-card-1440.png` (in the workspace root, NOT in the repo). | sizes |
| D44 | The minion passes the model's text through unfiltered: `aux-node/src/minion_chat.ts:31-32` (fleet agent_turn) and `aux-node/src/wire_ui_minion.ts:231-235` (`out.text` into Agent Chat). There is no tool-call markup filter in agent-runtime: a grep for tool-call tokens in non-test files finds none. Where the text starts: `agent-runtime/src/loop.ts` `finalizeTurn` (L2040) and the text join at L1696. | fixes |
| D45 | Answers wait for the judgement. `mission/src/judge/turn.ts:153-191` `judgeMission` always runs a model turn, even with 0 criteria, and always leaves the mission in judging. `mission/src/judge/confirm.ts:9-12` says "Only an owner action ends a mission". Step answers reach the Operation chat only as `report` rows (`mission/src/chat/project.ts:214-221`). | judge (server), opui (chat) |
| D46 | `auxiliary/packages/pane/src/desktop/node.ts:117-121` writes the UIA token to `os.tmpdir()` (C:\Windows\Temp under SYSTEM). The `catch` at `node.ts:126-130` hides a failed helper start without logging it. `pane/src/desktop/live-check.ts:78` makes the same tmpdir choice. | fixes |
| D47 | Restart dialog: `mission/static/operate.html:273-290` and `minion-operate.html:151-155`. The two pages style it with different classes (`minion-operate.css:467-494` `.dialog` vs `operate.css:807-838` `.dialog-backdrop`/`.confirm-dialog`; `.browser-dialog { max-width: 34rem }` at `operate.css:930`). Logic is in `restart.mjs`. | sizes |
| D48 steps | Each step becomes its own task. Overlord helper: `mission/src/assist/assist.ts:472-481` `handoffPrompt` ("if the mission has another step, do it ... take_work") hands one step at a time to `mission/src/plan/work.ts` `takeWork` (one E31 task per call). Planned path: `mission/src/plan/fanout.ts:102-130` (one task per step). The minion runs one task per agent in arrival order (`fleet/src/minion/intake.ts:10-11`), so the out-of-order clean-up (testrun 6) came from arrival order. Not confirmed which path testrun 6 took. | runner |
| D48 approvals x5 | `mission/src/runner/run.ts:204-206` asks the owner for every task (`#askOwner`, L254). | runner |
| D48 panes | `run.ts:222-236` calls `host.open` for every task. Chat-work tasks open no app (`run.ts:208-210`), so the agent opens its own pane each time. Nothing closes a mission's panes when the mission ends (`run.ts:16-18`). `AppHost.closeMission` exists (`aux-node/src/wire_services.ts:92`) but only a clean-up step uses it. | runner |
| D48 navigate | Hash-only navigate waits for `Page.loadEventFired` and times out at 15 s: `pane/src/driver/actions.ts:1135-1150`. | fixes |
| D48 judging | Never auto-done: the judgement is recorded, then waits for Confirm (`turn.ts:176-187`). `outcomeOf` (`confirm.ts:96-97`) gives `failed` for 0 rows (Testrun 5). Audit has no confirm row: `mission/src/trust/audit.ts:42-50` `CATEGORY_KINDS` has no `mission_goal_*` kinds. | judge |
| D48 / R78 UI | Start bar says "The result is being checked. It finishes by itself." (`mission/static/operate.mjs:224-225`). The Operation page has no Confirm/Override; only the old page has them (`chat.mjs:118` `messageActions`). The mission is re-read only every 4 s (`operate.mjs:1031-1032`), so after Confirm the page looks not-done. | opui |
| D49 | Duplicate tab: `aux-node/src/minion_pages.ts:270-274` returns `[...extPanes, ...localPanes]`; `/api/panes` at `minion_pages.ts:319-333` does the same. The label at `mission/static/minion-operate.mjs:47-49` names the second copy "by mission". Overlord side: `aux-node/src/wire_ui_overlord.ts:571` `livePanes` -> `mission/src/canvasstate/state.ts:89-93`, `canvasstate/minion_panes.ts:57`. | panes (lists, labels, close); runner (one pane per app, close on end) |
| D50 / D51 | Each panel polls on its own: `operate.mjs:572,630,1032,1167`; `minion-operate.mjs:609,765`; `tabs-machines.mjs:11` (2 s) and `:238`; `learn.mjs:67`; `assist-panel.mjs:487,673`. Only canvas shots react to a hidden tab (`operate.mjs:589`). `shared-es.mjs` already shares one EventSource. Reload happens only after a Restart reconnect (`operate.mjs:1919-1923`, `minion-operate.mjs:730-734`, `restart.mjs:226`). Not reproduced live. | poll |
| R78 | The goal check beside the mission picker (`operate.html:33-34`) does not exist yet. The Start bar is at `operate.html:116`. | opui (+ GET judgement in judge) |
| R79 | Learn API takes captures through `ApiLearnPorts.openCapture` (`mission/src/learn/apilearn.ts:84`), so it is pane-only today. Watch me gets coordinate events through `Recorder.feed` (`learn/recorder.ts:98`). The extension has debugger access (`browser-ext/src/debugger_driver.ts`, manifest `debugger`) but no network capture or page-listener messages (`browser-ext/src/protocol.ts:35`). Wiring is in `aux-node/src/wire_learn.ts:299,359`. | extlearn |
| R80 | The minion page shows Apprentice approvals in a separate panel: `minion-operate.html:86` `#run-approvals`, `minion-operate.mjs:238-239,363-380`, route `mission/src/minionui/ui.ts:375-380`. Learn API approvals use the same path (`aux-node/src/wire_learn.ts:299`). Agent Chat already shows pane approvals inline (`assist-panel.mjs:315-330`). Terminal approvals have their own buttons (`terminal.mjs:273-276`). | apchat |

## Cards and order

| Key | Items | Waits for |
|---|---|---|
| runner | D48 steps/approvals/panes, D49 one-pane + close on end | - |
| aptime | D42 | - |
| fixes | D44, D46, D48 navigate | - |
| extlearn | R79 | - |
| judge | D45, D48 judging/audit, GET judgement for R78 | runner (both edit aux-node/src/missions.ts) |
| opui | R78, D45/D48 UI (goal check, Start bar, plain chat) | judge |
| apchat | R80 | opui, aptime, fixes (assist-panel.mjs, operate.mjs, assist/approvals.ts, wire_ui_minion.ts) |
| panes | D49 lists/labels/close | apchat (minion_pages.ts, minion-operate.mjs, operate.mjs) |
| sizes | D47, D43 | apchat (minion-operate.html, operate.html/css) |
| poll | D50, D51 | panes, sizes (operate.mjs, minion-operate.mjs, restart.mjs, learn.mjs) |

## Orchestrator pre-steps and notes

- `@trellis/mission` runs tests only from `"src/**/*.test.ts"`. Static tests run through one-line bridges (`src/ui/operate.static.test.ts`). Every card that adds a `static/*.test.mjs` also adds its bridge; the bridges are in its owned files, so no pre-step is needed. Seven static tests have no bridge today: shared-es, loading, mission-label, card-size, context-meter, version-label, sample-tag-css. All seven pass on main (checked 30 Nov). Optional pre-step: widen the mission glob to also run `"static/**/*.test.mjs"` (as `@trellis/canvas` does). `restart.test.mjs` runs because `operate.test.mjs` imports it.
- `@trellis/aux-node` and `@trellis/agent-runtime` run only `src/*.test.ts` (flat). The cards put their new tests directly in `src/`. `@trellis/pane`, `@trellis/fleet` and `@trellis/browser-ext` use `**` globs.
- aptime is the only card that edits core (`core/internal/broker/appact.go`). Its accept line runs gofmt, go vet (linux and windows), the broker tests and core_size before the aux suites.
- Live checks after merge (orchestrator, not the cards): D42 late approve on ryzen/effibit01; D46 UIA on effibit01 without the TEMP workaround; D47/D43 1440px screenshots on both pages; D50/D51 on ryzen with the God's Eye View tab attached (not reproduced so far); D48/D49 a new testrun with 5 steps; then close the leftover :51763 console panes on ryzen and effibit01 (check they are stale first).
