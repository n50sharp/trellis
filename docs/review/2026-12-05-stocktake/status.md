# R113 stock-take: feature status against the core purpose (Kheira v1.0.6, main dfa010be)

Core purpose (Cheng 4 Dec): **mission objective -> plan -> steps executed through the apps on the machines -> result/report.**

Method: read-only. Code at `dfa010be` (release: Kheira 1.0.6). Evidence = file:line, test file/test name, e2e check id, CHANGELOG row.
E2E sources: `docs/e2e-effibit01/2026-12-04/report.md` (v1.0.4, in repo) and the 5 Dec v1.0.5 runs
(`docs/e2e-effibit01/2026-12-05/run.log`, `report.md`, `report-partb.md`, present in the main checkout, not yet committed).
No test suite was run (rule: not on this box). One scratch repro was run (A15, below). Unit-test names are cited, not seen passing
on this box (the worktree has no node_modules).

Status words: **works** (tests + e2e or released and not contradicted) · **partly** (works with a named gap) · **broken** (fails in e2e
or cannot work by code) · **not needed** (replaced or unreachable; see removal-list.md). Paths are relative to `aux/packages/` unless they
start with `core/` or `docs/`.

**Counts: 53 rows - works 24 · partly 15 · broken 5 · not needed 9** (rows 1-44 plus N1-N9; the six e2e checks in section D are
explained separately, not counted again).

## A. The core flow (objective -> plan -> steps -> report)

| # | Feature | Status | Evidence | Gap |
|---|---|---|---|---|
| 1 | Create a mission, edit its setup (D29) | works | `aux-node/src/missions.ts:857` createMission -> planAndPost; `:1045` updateMission; `static/mission-setup.test.mjs` "D29: ?mission=<id> loads THAT mission"; `stage-bar.test.mjs:344`; CHANGELOG D29 released v0.10.9 | no live re-check since 29 Nov |
| 2 | Objective -> plan worked backwards, steps with done-when (R112a/b) | partly | `mission/src/plan/turn.ts:104` planningPrompt ("Work backwards", :134), `:440` planMission; skills fed at `aux-node/src/missions.ts:739`; test `plan/steps.test.ts` "the Changi objective plans into 5 ordered steps" | unit tests use a fake planner; **no live mission run since R112** (the 4-5 Dec e2e has no mission check) |
| 3 | Approve the plan once in chat (R112c) | partly | `missions.ts:819` postPlan, `:840` approve -> missionStart with plan_approved; `mission/src/runner/run.ts:343-348`; tests `aux-node/src/r112c_plan_approval.test.ts`, `runner/r112c_approval.test.ts` | the Start button path `missions.ts:891-893` calls missionStart **without** plan_approved, so in Apprentice each machine asks again: two start paths, two approval rules |
| 4 | Machine picker per step (R48) | works | `plan/turn.ts:327` applyNamedMachine; `static/mission.test.mjs` R48 tests; CHANGELOG R48 v0.10.9, D32c fixed v0.10.11 | - |
| 5 | Steps go to the named machine's agent, in order, clean-up last (D38, R50, D48) | works | `mission/src/plan/fanout.ts:105` (one task per machine), `:182` clean-up last; `runner/run.test.ts:800` "D48 repro (testrun 6)"; `aux-node/src/wire_ui_overlord.test.ts` D38/D39 | - |
| 6 | Each step: learned skill -> app's direct way -> agent on the page (D95, R112d) | partly | `runner/run.ts:952` #tryStep; `aux-node/src/wire_learn.ts:2139` nodeStepPort | `StepPort.direct` (`runner/steps.ts:103`) is **not wired on the node** (learning `.trail/learnings/2026-12-04-r112d-once-steps-skill-direct-way-heng-2.md`); a "direct" step falls to the agent |
| 7 | Done-when check after each step | partly | `runner/steps.ts:272` confirmDoneWhen (word match on page lines); `steps.test.ts:231` | `StepPort.confirm` (`steps.ts:107`) not wired; canvas-drawn apps (D40) expose few words, so steps there likely never confirm (not tested live) |
| 8 | A step that cannot be confirmed pauses and asks (Retry/Skip/Stop) | works | `run.ts:1058` #pause, 30-min wait `run.ts:51`; `steps.test.ts:141/165/184/200` | unit only |
| 9 | Timed watch step, reports every ~30 s (R112e) | works | `run.ts:770-916` #runWatch (every_s 30, for_min 10 at `:773-774`); planner emits kind "watch" `plan/turn.ts:137`; `runner/watch.test.ts` (9 tests) | every check is one model turn (`StepPort.watchRead` `steps.ts:113` has no implementation); cost/latency unmeasured |
| 10 | Steps on a **desktop** app | broken | `aux-node/src/wire_services.ts:95` paneAppHost.open throws `no <source> app host on this node` for any non-web app -> task blocks (`run.ts:385-387`) | `run.test.ts:166` passes only with a fake host; R100 canvas part on hold |
| 11 | Steps on a tab the owner attached with the add-on | partly | `wire_services.ts:62-63` comment: "attached extension tabs ... are never reused or closed here" - the mission opens its own pane | the God's Eye View the owner sees is not the one the mission drives; by design (D48/R68), but it splits what the owner sees from what runs |
| 12 | Goal check, finish by itself, Complete in the goal check (R78, D45) | works | `mission/src/judge/turn.ts:158` finishByItself, `:178` judgeMission; `missions.ts:1473` stuck sweep; `judge.test.ts:219/236/247`, `aux-node/src/judge_auto.test.ts`, `static/operate.test.mjs:2485-2553` | - |
| 13 | Mission report card at the end (R112f) | works | `mission/src/kanban/report.ts:141` buildMissionReport, posted once `missions.ts:1408-1456`; `aux-node/src/missions_report.test.ts` | never seen live |
| 14 | Set up again and rerun an ended mission (R122) | works | `missions.ts:1036/1050/1105`; `missions_rerun.test.ts:150/201/219`; released 1.0.6 (`dfa010be`) | not live-tested; route `/<id>/rerun` (`mission/src/web/routes.ts:741-756`) has no page caller yet - chat path only |
| 15 | Three trust modes (R73) | works | `run.ts:343`, `fanout.ts:119`; `modes_r73.test.ts:123/137/146`; e2e009 `TrustModes` | - |
| 16 | Start button + plain state (R70) | partly | `static/operate.test.mjs:2149-2276` | bypasses plan approval, row 3 |
| 17 | Clean-up step closes only what the mission opened (R68) | works | `fanout.ts:182`, `run.ts:1102-1128`; `run.test.ts:536-585` | - |
| 18 | Delete missions (R71) | works | `missions.ts:1068`; `operate.test.mjs:2286-2378` | - |
| 19 | Agent Chat Talk-to list, mission agent, mission context in chat (R89, R55, R86) | works | `mission/src/assist/r89.test.ts`; `aux-node/src/r86_chat_context.test.ts` | - |
| 20 | End-to-end test of the whole flow | broken | none for the R112 shape: `core/e2e/e2e009/scenarios_test.go` TestE2E009MissionCore predates R112 (last change `5f8452e7`, 30 Nov: no done-when, no chat plan approval, no report); `missions_rerun.test.ts:150` injects the task result and skips the runner | the core purpose has no automatic check |

## B. Working through the apps (skills, explore, open, add-on)

| # | Feature | Status | Evidence | Gap |
|---|---|---|---|---|
| 21 | Owner Open app, web (Kheira's own browser) | works | e2e A13 PASS (5 Dec); `static/open-app.test.mjs` | - |
| 22 | Agent opens a page (Kheira's own browser) | works | e2e A12 PASS (one pane, no loop error; D80 fixed) | - |
| 23 | Agent opens a page in the **real browser** through the add-on | broken | e2e B9 FAIL: agent answered "Done ... now open in your real Edge" but no pane and no tab appeared; add-on navigate counts an ack as success `mission/src/browserext/service.ts:997-999` (code-review F6) | agent reports Done for nothing |
| 24 | Open a desktop app by name / command line (R81, R98) | works | `aux-node/src/r81_open_desktop.test.ts`; released v0.11.2/v0.11.4 | Windows only |
| 25 | Installed Edge app opens in real browser (R107, D72, D90) | partly | `static/open-app.test.mjs` R107; e2e B7 SKIP (test apps could not be installed) | never checked live |
| 26 | Run a learned skill by name | works | e2e A10 PASS ("Live Flights is now ON. Verified"), A11 PASS (button gone -> `needs_agent`) | - |
| 27 | Watch/Learn: record the owner's steps, replay them (R72, R84) | broken | e2e B6 FAIL: skill saved with 3 steps, replay status `failed`, counters `[0,0,0]` (want `[1,1,1]`) | recording works, replay does not |
| 28 | Skill named after the app/page title (D74, D78b, D104) | partly | e2e A18 PASS (4 Dec, canvas tab); B8 FAIL (add-on tab: filed under `127.0.0.1:47811`) | add-on tab with late title |
| 29 | Explore an app by itself, one approval (R108, R110, R114-R121) | partly | A19, B4, B5 PASS; **A15 FAIL both 5 Dec runs (0 approvals)**; A16 FAIL 4 Dec (6 skills, want 10+) | A15 root cause found and reproduced, not fixed by 5353fbce: every add-on tab is listed twice (code-review F1) |
| 30 | Skill test-run / repair / direct way (D95-D97) | partly | `mission/src/learn/skilltest.test.ts`, `repair.test.ts`, `direct_way.test.ts`, `aux-node/src/wire_learn_repair.test.ts`; A10/A11 PASS | not checked live after v1.0.4 |
| 31 | Skill check-up on request (D102) | works | `aux-node/src/wire_learn_checkup.test.ts:83`, `checkup.test.ts` | no live run |
| 32 | Desktop "Watch me" (R75-8 UIA learn) | broken | `mission/src/learn/uia_learn.ts:105` UiaLearnService is created only in `uia_learn.test.ts:30`; nothing in aux-node builds it (rg) | never wired |
| 33 | Browser add-on attach / detach / live picture (D34, D36, D84, D105) | partly | B2, B10 PASS; **B1 FAIL** (canvas frames 1->1); A5 PASS | D105 live feed needs the 1.0.6 add-on installed; not re-tested |
| 34 | Add-on side panel chat, Thinking, one answer (R109, D85) | works | B3 PASS; A6/A6b/A7 PASS 5 Dec | - |
| 35 | Overlord sees each minion's canvas (R51) | works | e2e A5 PASS; `aux-node/src/fleet_panes.test.ts` | - |
| 36 | Stop ends a long turn | works | e2e A9 PASS (ended 4 s after stop) | - |
| 37 | Agent knows the attached tab is open | works | e2e A8 PASS | - |

## C. Running the machines

| # | Feature | Status | Evidence | Gap |
|---|---|---|---|---|
| 38 | Approvals as chat messages (R80) incl. time-out note (D79) | partly | `mission/src/assist/approvals.ts:220-263`; B4 PASS; **A20 FAIL** (run 1) - see section D | explore/run approvals have no deadline by design |
| 39 | Restart Kheira, pages and tab come back (R34) | partly | A22 run 1 FAIL (test rule, section D); tab back after 35 s; picture frozen after restart (D105, fixed in 1.0.6, not re-tested) | - |
| 40 | Light page polling (D51, D99, D106) | partly | **A2 FAIL**: overlord 3.19 req/s (limit <3), minion 1.63; D106 change in 1.0.6 (`a41d7412`) not measured live | - |
| 41 | Residue clean-up by asking the agent (R111) | works | `missions.ts:1147-1210`; `mission/src/cleanup/cleanup.test.ts` | no e2e |
| 42 | JEV fast route (R76, watch-only) | partly | A21 PASS (records); skills agree 0/5 and 0/3 (run.log line 29) | has not picked right once yet |
| 43 | Voice in Agent Chat (R77) | works | D55 live "Listening" 1 Dec; released v0.11.3 | off the core flow; kept |
| 44 | Minion re-joins after sleep / network loss (D87) | works | `aux-node/src/node_reconnect.test.ts`; CHANGELOG D87 approved v1.0.4 | core-only restart leaves fleet.subscribe dead (code-review F4) |

## Not needed (replaced or unreachable) - detail in removal-list.md

| # | Feature | Status | Evidence |
|---|---|---|---|
| N1 | Old mission page `static/index.html` (+ mission.mjs, plan-steps.mjs, Start button there) | not needed | R78 "That page is nolonger in use" (CHANGELOG:141); `/mission/` redirects `mission/src/web/routes.ts:490-495`; still served by the catch-all `routes.ts:813-822`; no href links it |
| N2 | Old setup page `static/setup.html` | not needed | GET redirected to the flow step `routes.ts:490`; only link in dead `tabs-machines.mjs:13` |
| N3 | Operation page drawer "Approvals" tab (separate approval list) | not needed | R80: approvals arrive in Agent Chat "no separate panel"; drawer tab still mounted `static/operate.mjs:1823`, badge poll `:1794-1815` |
| N4 | Machines / Updates / Backup / Rules tabs of the old ops shell | not needed | registered into the shared registry (`static/tabs.mjs:142-146`) that no live page mounts: `mountTabs` only in orphan `static/sidepanel.mjs:278` and operate's private registry `operate.mjs:1822-1827` |
| N5 | Change / recommendation / order approval cards | not needed | `findApprovalRenderer` (`static/change-card.mjs:37`) has no non-test caller (`trail callers findApprovalRenderer`: tests only) |
| N6 | Old canvas side-panel shell `static/sidepanel.mjs` | not needed | no loader: rg finds only itself, its test and `mission/src/ops/tabs.static.test.ts` |
| N7 | Separate "Learn API" / "Watch me" add-on starters (pre-R84) | not needed | `browser-ext/src/sidepanel_api.ts:512-555` startLearnApi/startLearnRec: callers only `browser-ext/test/learn_ext.test.ts`; panel uses startWatchLearn `:649` |
| N8 | Standalone handover timer | not needed | `aux-node/src/handover.ts:288` HandoverTimer: `trail callers` -> only handover.test.ts; CronService replaced it |
| N9 | Add-on side panel's own Watch/Learn approval cards (`#learn-approvals`) | not needed (check live) | `browser-ext/src/sidepanel.ts:228-253`; the same `run:<n>` rows already arrive as chat messages with buttons (`mission/src/minionui/ui.ts:477`, D76) - likely shown twice, not run live |

## D. Open effibit01 e2e failures (v1.0.5, 5 Dec 08:08-08:49)

| Check | Result | What the code says | Verdict |
|---|---|---|---|
| **A2** pages stay put, light polling | FAIL: overlord 3.19 req/s, minion 1.63 (run.log:9) | D106 slowed timers in 1.0.6 (`a41d7412`); not measured. A pending approval keeps the chat poll at 1.5 s (`static/assist-panel.mjs:988-990`) and explore approvals never expire, so a forgotten card holds the faster poll | product: partly fixed, re-measure on 1.0.6 with no pending approval; test: log a per-path histogram |
| **A3** canvas keeps one size (2 min) | run 1 FAIL sizes 991x812 / 1377x808 / 1377x812 (run.log:8); run 2 "PASS" with sizes `[(None,0)]`, frames 1->1, pictures err 22 (run.log:35) | the 386 px width jump = Edge side panel opened while the test waited for a human attach (no resize code in `browser-ext/src`, only `setPanelBehavior` `background.ts:141`); run 2 is the D105 frozen picture, a false pass (`~/trellis-demo/e2e-effibit01.py:180` passes on one distinct size) | run 1 environment (suspected); run 2 test bug + D105 |
| **A15** exploring asks once | FAIL both runs: 0 approvals (run.log:26, :36) | **product bug, reproduced** (code-review F1): add-on tabs listed twice -> "Which app should I explore?" -> no approval card | v1.0.7 fix |
| **A20** approval time-out shown | run 1 FAIL "still pending after 12 min" (run.log:28); run 2 "PASS" denied after 8.1 min, by null | the explore approval is a run-approval with `deadline: 0` and no `expires_at` (`mission/src/assist/approvals.ts:220-233`); Kheira's own explore start passes no `waitMs` (`aux-node/src/wire_learn.ts:1507`) -> it never expires by design; pane approvals wait 15 min (`pane/src/controller/act.ts:39`) and then stay `pending`+`late` (`approvals.ts:251-257`) | the check and the product disagree on the rule; decide (code-review F3) |
| **A22** restart recovery | FAIL (run.log:30): "back with tab after 35 s; answer: ready" but flagged the info line `starting aux-node` | test rule `BAD = ...|starting aux-node` (`~/trellis-demo/e2e-effibit01.py:70`) counted the deliberate restart's info line; the script was patched after run 1 (lines 112-113). Real gap: A22 does not check that pictures resume (D105) | test bug; product D105 fixed in 1.0.6, not re-tested |
| **A23** aux log clean | FAIL: "1 error line, 10 'read EPIPE'", first `{"level":"warn","msg":"fleet/missions","error":"read EPIPE"}` at 00:33:52Z (run.log:31) | the "error" line is the same info `starting aux-node` line; the 10 EPIPE: restart `all` on Windows stops the core first and kills aux ~10 s later (`core/internal/supervisor/restart_windows.go:39-47`), every aux call in between logs `warn fleet/missions` (`aux-node/src/main.ts:177-178`) | real but harmless noise; v1.0.7 fix (code-review F5) |

Also still open from Part B (5 Dec 01:33, add-on 1.0.4): B1, B6, B8, B9 FAIL, B7 SKIP (rows 23, 27, 28, 33).

## E. Bookkeeping

- CHANGELOG statuses are behind git: R112, D92-D104 say "building (v1.0.4)" but are merged before the 1.0.5 release; R122 says "building" but is in `dfa010be` (release 1.0.6); R78 and R80 say "asked" but the v0.11.1 release notes (CHANGELOG:330) list both as released; there is no v1.0.4-v1.0.6 release section. R113 itself says "asked (after v1.0.4)".
