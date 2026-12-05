# R113 code review: unused, replaced and duplicated code, plus defects (Kheira v1.0.6, main dfa010be)

Read-only review. Paths are relative to `aux/packages/` unless they start with `core/`, `docs/` or `~`. Line counts are `wc -l`.
Every finding names the command or file:line it rests on. **CONFIRMED** = grep/trail/code read shows it. **LIKELY** = read from
code, not run. **Owner decision (Cheng 5 Dec): every removal and fix below goes into Kheira v1.0.7.** Nothing was changed here.

## 1. The suspects from the card

| Suspect | Verdict | Evidence |
|---|---|---|
| Old watch jobs vs the timed watch (R112e) | **RULED OUT as duplicate - keep both.** | R50 chat watch jobs `mission/src/chat/work.ts` (386 lines, open-ended, alert-on-condition, every 5 min `:11`, started from Agent Chat `aux-node/src/wire_ui_overlord.ts:517-540`) and the R112e step `mission/src/runner/run.ts:770-916` (bounded `for_min`, reports every check, part of a plan) have different contracts. `aux-node/src/cron.ts` + `scheduler/` host the daily/weekly handover only (`cron.ts:34-36`). Dead parts found: `HandoverTimer` (item R8) and the unimplemented `StepPort.watchRead` (`runner/steps.ts:113`, `rg watchRead --glob '!*.test.*'` -> only the interface and `run.ts:841-850`). |
| Older approval panels vs chat approvals (R80) | **CONFIRMED, 3 leftovers.** | (a) operate drawer "Approvals" tab still mounted `static/operate.mjs:1823` + badge poll `:1794-1815`, backend `mission/src/ops/approvals.ts`; (b) change/recommend/confirm cards: `findApprovalRenderer` (`static/change-card.mjs:37`) has no non-test caller (`trail callers findApprovalRenderer` -> `trust-cards.test.mjs`, `change-card.test.mjs` only); (c) add-on side panel `#learn-approvals` cards `browser-ext/src/sidepanel.ts:228-253`, a second Approve/Deny for rows the chat already shows (LIKELY double, not run live). Minion page own panel: RULED OUT, already gone (`static/minion-operate.mjs:410-411`). Terminal row buttons: keep by decision (`.trail/learnings/2026-12-01-r80-approvals-are-chat-messages-heng.md`). |
| Leftover Trellis-era names/pages | **Pages: CONFIRMED (index.html, setup.html). Visible text: 2 server strings.** | `aux-node/src/browser_ext.ts:280,286` "...the link to Trellis on this machine is down/back..." (logs/status). Static html/mjs and add-on manifest: 0 visible hits (`rg -n 'Trellis' -g '!*.test.*' aux/packages/*/static`, manifest.json:26 says Kheira). Stale comment `mission/src/assist/assist.ts:111` (`else "Trellis"`, default is "Kheira" in `agent-runtime/src/default_rules.ts:7`). Internal names (trellisd, services, `/get/trellis-browser-ext.zip`, Go service display names) are R105 backlog - **not** removal items. |
| Retired pages still served | **CONFIRMED.** | `static/index.html` served by the catch-all `mission/src/web/routes.ts:813-822` (`/mission/static/index.html`, `/mission/index.html`); only `/mission/` and `setup.html` are redirected (`:490-495`). `rg 'href="./index.html\|static/index.html'` -> nothing. `join.html` on the overlord: served, unlinked, harmless (live on the minion). |
| Duplicate pane pickers | **CONFIRMED (two hand copies + one independent).** | overlord Main/Canvas 2 `static/operate.mjs:1629-1690`, minion `static/minion-operate.mjs:432-460` (both use `paneLabel`, `static/pane-label.mjs:49`, but the option loops are copied); canvas page `canvas/static/app.mjs:812-847` (own label format `:839`, hidden when embedded). Server dedupe is shared (`mission/src/canvasstate/state.ts:46`). Consolidation is optional, low value (item R14). |
| Dead API routes | **CONFIRMED, see table 2.3.** | route registrations below; callers checked with `rg` over static/, browser-ext/, cli/, core/. |
| Unused exports | **CONFIRMED, 25 checked, ~10 worth removing.** | method: every `export` in mission/src, aux-node/src, tools/src counted against non-test identifiers, re-checked with `rg -w` and `trail callers`. Table 2.4. |

## 2. Unused / replaced code (removal candidates for v1.0.7)

### 2.1 Retired pages and their modules

| Item | Files (lines) | Replaced by | Evidence | Risk | Tests that change |
|---|---|---|---|---|---|
| Old mission page | `static/index.html` 222, `mission.mjs` 653, `mission.css` 375, `board.mjs` 2, `plan-steps.mjs` 94, `chat.css` 252, `chat.mjs` mountChat + auto-mount `:308-576` (~265 of 576; helpers above `:308` are live), route `/<id>/plan` `mission/src/web/routes.ts:687-718` (32, only `mission.mjs:424,552` call it) | Operation page + goal check (R78), Start button (R70), Agent Chat | R78 CHANGELOG:141 "That page is nolonger in use"; `routes.ts:491` comment "old index.html retired"; no href; `mission.mjs` imported only by index.html | low: typed-URL users only; `core/e2e/e2e009/rig_test.go:168` mentions the page | `mission/src/web/static-page.test.ts` (19 refs), `static/mission.test.mjs` (move its R48 tests onto mission-setup first), `rig_test.go:168` |
| Old setup page | `static/setup.html` 138, `setup.css` 453 (also linked by `mission-setup.html` - keep the css rules it uses, or move them) | Welcome / Join flow pages | `routes.ts:490` redirects GET setup.html; only link `static/tabs-machines.mjs:13` (dead). `setup.mjs` stays: `static/team.mjs:14` imports it | low; check `mission-setup.html` styling | setup-page tests if any (`rg setup.html static/*.test.mjs`) |

### 2.2 Old ops-shell tabs and cards no live page shows

Mechanism (CONFIRMED): `static/operate.mjs:19` imports `ops.mjs`, which side-imports 10 modules (`ops.mjs:3-12`). They register into the **shared** registry `static/tabs.mjs:142-146`, but the Operation page mounts a **private** registry (`operate.mjs:1822-1827`); the only shared `mountTabs` caller is the orphan `static/sidepanel.mjs:278`.

| Item | Files (lines) | Evidence | Risk | Tests |
|---|---|---|---|---|
| Old canvas side-panel shell | `static/sidepanel.mjs` 289, `static/sidepanel.css` 230 | no loader (`rg -ln sidepanel.mjs` -> itself, its test, `mission/src/ops/tabs.static.test.ts`); browser-ext ships its own sidepanel | none | `static/sidepanel.test.mjs` 374, `mission/src/ops/tabs.static.test.ts` 48 |
| Machines / Updates / Backup tabs | `tabs-machines.mjs` 288, `machines.css` 239, `updates.mjs` 4 (no-op), `backup-card.mjs` 188, `backup-card.css` 87; routes `mission/src/updates/api.ts` 53 (+ `rollout.ts` 292 if unused elsewhere), `mission/src/backup/api.ts` 49 + 503 stub `aux-node/src/wire_tail_overlord.ts:134-138` | never mounted (above); Team page covers machines; `updates`/`backup` routes have no non-test caller | low; check `rollout.ts`/`backup/schedule.ts` importers before deleting | `backup/card.static.test.ts`, `updates/api.test.ts`, `machines.test.mjs` |
| Rules editor tab | `rules-tab.mjs` 852, `rules.css` 253, route `mission/src/rules/api.ts` 377 (mounted `wire_tail_overlord.ts:129`) | only rules-tab calls `/mission/api/rules/*`; tab never mounted. Keep `rules/compile.ts`, `diff.ts`, `drafts.ts` unless they too lose callers | **owner decision**: remove, or re-link it (it is the only page to edit policy rules) | `rules/api.test.ts` 320, `rules/rules-tab.static.test.ts` |
| Change / recommendation / order cards | `change-card.mjs` 431, `change-card.css` 249, `recommend-card.mjs` 231, `confirm-card.mjs` 262, `trust-cards.css` 193; routes `/changes` `routes.ts:793-801` (+ `changes/api.ts` 40; it always answers 503: `aux-node/src/missions.ts:1620` passes only `{service}`) and recommendations done/dismiss `routes.ts:771` -> `trust/recommend.ts:116-154` | `findApprovalRenderer` never called (above) | low | `change-card.test.mjs` 398, `trust-cards.test.mjs` 353, `changes/card.static.test.ts`, `trust/cards.static.test.ts` |
| Drawer "Approvals" tab (duplicate of chat approvals) | `tabs-approvals.mjs` 365 (`renderApprovals`), `approvals.css` 214, `mission/src/ops/approvals.ts` 262, operate edits ~30 (`operate.mjs:22,1794-1815,1823`, `operate.html:47-55,71-72`) | R80: approvals in Agent Chat, "no separate panel"; same core `app.act` approvals reach chat via `pane/src/controller/act.ts:880` | **owner decision** (it is still visible as "Plan & approvals"); keep Alerts/Audit/Findings tabs. `confirm-card.mjs:9` imports `formatCountdown` from it - remove together | `static/approvals.test.mjs` 236, `mission/src/ops/approvals.test.ts` 175, `operate.test.mjs`/`operate-poll.test.mjs` (badge) |

Keep: `tabs-builtin.mjs` (imported by live tabs-approvals/tabs-live/tabs-findings), `audit-tab.mjs`, `counts.mjs`, `mode.mjs`, `stop.mjs` (live through operate or ops.mjs) - trim `ops.mjs` to those.

### 2.3 Routes with no live caller

| Route | Registered | Callers | Verdict |
|---|---|---|---|
| `leftovers`, `leftovers/clean` | `mission/src/web/routes.ts:555-581` | none; R111 agent tool uses the bus (`agent-runtime/src/loop.ts:883`); R111 dropped the button | remove (item R6) |
| `minion/run-approvals(/<id>)` | `mission/src/minionui/ui.ts:425-436` | `core/e2e/e2e009/trust_modes_test.go:389` only | keep (test hook) |
| `updates`, `updates/rollout`, `backup*`, `rules/*`, `/changes`, recommendations, `/<id>/plan` | above | dead modules only | goes with 2.1/2.2 |
| `traces`, `traces/otlp`, `metrics` | `mission/src/traces/api.ts:31-60` | none in repo | keep: export views for outside tools (decide later) |
| `/<id>/rerun` | `routes.ts:741-756` (R122) | none yet; rerun goes through chat/ledger (`tools/src/index.ts:43`) | keep: brand new, likely wants a button |
| add-on `learn/api/start`, `learn/rec/start` | `mission/src/browserext/http.ts:131-142` | only dead `startLearnApi`/`startLearnRec` | remove (item R5) |

### 2.4 Unused server code

| Item | File:line (lines) | Replaced by / why | Evidence | Tests |
|---|---|---|---|---|
| `HandoverTimer` | `aux-node/src/handover.ts:288-404` (117) | `registerHandoverJobs` on CronService (`handover.ts:1` header) | `trail callers HandoverTimer` -> handover.test.ts only | `handover.test.ts` (timer part) |
| R76 JEV slot filling | `mission/src/fast/slots.ts` (309) | never wired | whole module has no non-test importer | its test |
| R77 endpointing benchmark | `mission/src/voice/endpointing.ts` (331) | offline benchmark; `static/voice.mjs:13` cites it in a comment only | no non-test importer | its test (keep if Cheng wants the benchmark) |
| Electron-as-CDP path | `pane/src/desktop/electron.ts` (181); dev script `pane/src/desktop/live-check.ts` (191) | R75-8 path never wired | `planElectronLaunch`, `launchElectronCdp` no non-test user; live-check has no reference | electron tests |
| Desktop Watch me (UIA learn) | `mission/src/learn/uia_learn.ts` (211), `uia_record.ts` (326) | never wired (status row 32) | `UiaLearnService` built only in `uia_learn.test.ts:30` | **owner decision: wire it or remove it** |
| Add-on pre-R84 starters | `browser-ext/src/sidepanel_api.ts:512-555` (~44) | `startWatchLearn` `:649` (R84/R106) | `trail callers startLearnApi` -> `browser-ext/test/learn_ext.test.ts` only | learn_ext.test.ts |
| Dead CSS | `static/learn.css:15-60` (`.learn-api-toggle`, `.learn-api-badge`, ~46) | R84 one button | no mjs/html emits the classes; `operate.test.mjs:2466` asserts it is absent | `learn.test.mjs:422` |
| Small unused exports | `MISSION_PLAN_TOOL` `mission/src/plan/parse.ts:106` (12, no users at all), `nodeLearnVocab` `aux-node/src/wire_learn.ts:2130` (9, none), `hasChange` `mission/src/learn/tool_way.ts:278` (6, none), `endWords` `mission/src/learn/goal.ts:59` (4, none), `SESSION_TTL_MS` `mission/src/browserext/service.ts:14` (2, none), `createOperateContext` `assist/context.ts:62` (20), `applyVocab` `learn/vocab.ts:193` (23), `learnReviewMessages` `assist/learn_review.ts:19` (5), `FINDING_TOOL_SPEC` `findings/tool.ts:62` (17) - last four only re-exported from an index.ts | - | `selfcount` + `rg -w` per symbol | none / trivial |
| Always-false `tts` flag (Kokoro dropped, R90) | `mission/src/voice/assets.ts:150-151,213`, `protocol.ts:45`, `server.ts:122-125,191` (~10) | R90 | page never reads `tts` (`rg tts static/voice.mjs` -> nothing) | voice protocol tests |
| `StepPort.watchRead` (optional port, no implementation) | `runner/steps.ts:113`, `run.ts:841-850` (~15) | - | see section 1 | keep if a fast read is planned (JEV `checkplan` is the obvious feeder) - **do not remove**, listed for awareness |

Keep on purpose: `tools/src/skill_checkup.ts` CHECKUP_SKILL_TEXT (drift guard), R100a desktop capture (reachable on Windows: `aux-node/src/panes.ts:1192-1199`).

### 2.5 Spikes (13.3k lines, mostly lock files and probes)

| Spike | Lines (git ls-files) | Wired in? | Verdict |
|---|---|---|---|
| `aux/spikes/x2-sqlite` | 883 | no | remove |
| `spikes/l1-footprint` | 1194 | own go.mod, no refs | remove |
| `spikes/r75-uia` | 2524 | comment only (`mission/src/learn/uia_record.test.ts:2`) | remove (findings are in docs) |
| `aux/spikes/m1-embed` | 4558 (lock file most) | `memory/src/model-files.ts:136-138` fallback model folder | remove + drop the fallback lines |
| `aux/spikes/x1-pi-socket` | 636 | `aux/pnpm-workspace.yaml:3`, lock `:142`; its test runs in `scripts/ci.sh:81` | remove + edit workspace/lock |
| `core/spikes/w1-winfence`, `w2-selfreplace` | 2123 + 1403 | inside core module, `go vet/test ./...` (`scripts/ci.sh:18-20`) | remove (shortens CI) |

### 2.6 Duplicates (consolidate, not urgent)

- browser-ext vs pane/driver mirrored modules - **intentional** (no Node imports in the add-on, `browser-ext/src/netcapture.ts:2`): sensitive (compactText byte-identical), netcapture, snapshot, keys. Keep; add a parity test so fixes land in both.
- `generateUuidV7` x3: `aux-sdk/src/uuidv7.ts:85`, `fleet/src/minion/uuidv7.ts:73`, `scheduler/src/uuidv7.ts:73` (~80 lines each; scheduler/fleet can import aux-sdk).
- `atomicWrite` x5: `mission/src/minionui/ui.ts:137`, `mission/src/welcome/isolation.ts:55`, `welcome.ts:78`, `skills/src/common.ts:22`, `tools/src/files.ts:42` - one shared helper fixes F8 too.
- flow-nav x2: `static/flow-nav.mjs` (89) and `mission/src/minionui/flow-nav.mjs` (69).
- pane pickers (section 1).

## 3. Defects (v1.0.7 fixes)

| # | Defect | Where | Evidence | Sev | Fix sketch | Test to add |
|---|---|---|---|---|---|---|
| **F1** | **Explore asks 0 approvals when 2+ apps are open (A15).** Every add-on tab is listed twice, so "explore God's Eye View" matches 2 rows and the agent asks "Which app?" instead of starting. The D107 fix (5353fbce) does not cover it. | `aux-node/src/wire_learn.ts:1467-1482` explorePort.panes() = `ctl.list()` + `ext.list()`; `ctl` is the node controller already merged with add-on tabs (`aux-node/src/panes.ts:1172-1173,1245` withTabs; `browser_ext.ts:643` list = base + service.list()); `mission/src/assist/explore_chat.ts:122-124` needs `named.length === 1` | **CONFIRMED + reproduced**: `node --experimental-strip-types a15.mts` (scratch) -> dup rows `{"say":"Which app should I explore? I see Example Domain, God's Eye View..."}`; deduped -> `{"pane":{"pane_id":"x-1-s",...,"via_addon":true}}` | high | drop `ctl` rows whose id `ext.isExtId()`; dedupe `named` by pane_id | wire-level test with the merged controller, 2 add-on tabs + 1 owner pane |
| F2 | Start button skips the chat plan approval | `aux-node/src/missions.ts:891-893` startMission -> missionStart without `plan_approved`; runner asks per machine `mission/src/runner/run.ts:343-348` | CONFIRMED (code) | med | one start rule: Start = approve the plan (post/close the plan card) | Start in Apprentice asks once |
| F3 | Approval time-out rule unclear (A20): explore/run approvals never expire, pane approvals end as "pending+late" | `mission/src/assist/approvals.ts:220-233` (`deadline: 0`, no expires_at), `:251-257`; `aux-node/src/wire_learn.ts:1507` (no waitMs); `pane/src/controller/act.ts:39` (15 min) | CONFIRMED (code); LIKELY also: owner Stop does not close run approvals (`aux-node/src/agent_control.ts:53-58` cancelAll releases chat items only; runner never calls `runApprovals.cancelTask`) | med | Cheng decides: give explore/run approvals a deadline (e.g. 15 min) + `expires_at` + "ran out of time" text, and make Stop cancel them | approval expires -> note shown; Stop closes a run approval |
| F4 | `fleet.subscribe` never reconnects after a core-only restart: a minion stops getting task.assign/cancel until aux restarts | `aux-node/src/fleet.ts:587-614` (error/connect/data handlers, no close/resubscribe) | CONFIRMED (code); heartbeat does reconnect (`aux-node/src/node.ts:254-257`) | med | resubscribe with backoff on close/error (pattern `panes.ts:116`) | fake core closes the socket; later task.assign still arrives |
| F5 | Restart "all" on Windows logs ~10 `read EPIPE` (A23) | `core/internal/supervisor/restart_windows.go:39-47` stops core first, ends aux ~10 s later; `aux-node/src/main.ts:177-178` onServiceErr logs every failed call, ignores shutdown | CONFIRMED (run.log:31 + code) | low | end aux first, then core, then start both; log one down/up pair | script order unit test |
| F6 | Add-on navigate reports ok on a bare ack -> agent says "Done" for nothing (B9) | `mission/src/browserext/service.ts:997-999` | LIKELY cause of B9 (code + e2e) | med | check the tab URL reached the asked origin, else `ok:false` in plain words | ack with unchanged URL -> not ok |
| F7 | Mission steps cannot use a desktop app; owner-attached tabs are never used by a mission | `aux-node/src/wire_services.ts:95` (throws for non-web), `:62-63` | CONFIRMED (code) | med (core-purpose gap) | design card: app host for desktop (UIA) and for an attached tab | - |
| F8 | Non-atomic JSON state writes (same class as assist.ts fix ed2c0d20/277187fc) | `fleet/src/minion/update.ts:49` (update offer read after core restart - highest risk), `aux-node/src/handover.ts:274` (cron jobs; torn file -> jobs come back empty), `mission/src/chat/work.ts:93` (chat-work.json), `aux-node/src/skills_home.ts:232` (skills marker), `mission/src/openapp/service.ts:57` (permit store), `aux-node/src/cron.ts:386` (blob fallback) | CONFIRMED (code) | med | one `atomicWriteJson` (tmp + fsync + rename, like `aux-node/src/config.ts:736-741`) | writer throws mid-write; reader still sees old content |
| F9 | chat-work.json concurrent saves | `mission/src/chat/work.ts:223` `#save` called from `:188,203,245` (inside `#exclusive`) and `:338` (outside) | CONFIRMED (code) | low | chain saves on one promise + F8 | two saves at once -> valid file |
| F10 | Maps never pruned | `aux-node/src/wire_learn.ts:573` extPageTitles (set `:599`, never deleted; ids change per add-on session), `:819` ended (set `:1051`) | CONFIRMED (code) | low | delete on detach / LRU cap | - |
| F11 | Stale 2-min countdown fallback for approvals | `mission/src/ops/approvals.ts:34` DEFAULT_TTL_MS 120_000 vs 15 min real wait (D42) | CONFIRMED (code) | low | goes away with the drawer tab (2.2) or set to 15 min | - |
| F12 | Visible "Trellis" in add-on link messages | `aux-node/src/browser_ext.ts:280,286` | CONFIRMED | low | say "Kheira" | kheira_names test |
| F13 | Polling still near the limit (A2) | `static/assist-panel.mjs:986-990`: any pending approval keeps the 1.5 s poll; explore approvals never expire (F3) | CONFIRMED (code); 1.0.6 not measured | low | F3 + slow the poll for old pending cards | A2 re-run on 1.0.6 |

### Test-script defects (outside the repo, `~/trellis-demo/e2e-effibit01.py`; orchestrator-owned)
- T1 A22/A23 counted the info line `starting aux-node` as an error (`:70` BAD regex) - patched after run 1 (lines 112-113, 469-470).
- T2 A3 passes on one distinct size even when every size is `None` and frames do not move (`:180`): fail when css_w is None, frames do not advance, or picture errors > ok.
- T3 A22 does not check that pictures resume after a restart (the D105 case): require last_seq to advance within 30 s.
- T4 A3 run 1: close the Edge side panel before measuring (the 386 px jump matches it).
- T5 No mission check at all: add create -> plan -> approve -> step (skill + agent) -> watch -> report to the plan (status row 20).
