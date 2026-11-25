# Plan 012: The three trust modes: Advisor, Operator, Supervisor (sprint 13)

Why: Cheng, 25 Nov 2026, after the pitch deck (Command Governance, "Graduated Trust with Tamper-Evident Accountability"): **"put the three trust mode first, any-screen next release"**. The deck's three modes (Advisor: agents observe, correlate and draft, the human executes 100%; Operator: agents execute multi-console orders on one human click; Supervisor: agents run routine SOP workflows, the human supervises with override controls) and its audit-ready ledger (every screen observation, mission order, human override and execution timestamp) are sprint 13. Any-screen control (E16-S08 vision and virtual-desktop fallback, E16-S16 Windows virtual desktop, desktop and native consoles, camera walls) is release 2. The old sprint 13 "fleet and safety tail" (46) moves to sprint 14 and the admin pages (31) to sprint 15 (`docs/plan-ui-setup-first.md`). Owner standing orders honoured: desktop only (`check()` keeps the phone guard); no hard-coded app (`check()` greps for the known app names and origins; SOP rules and the e2e label are data); "ignore all the risk, too much safeguards" (a mode means only what spec.md design decision 3 says); core budget 45,000; prototype mode. Spec: `spec.md`; cards: `tasks.md` and `../../scripts/s13_trust_cards.py` (dry-run; `--dry`, `--totals`, `--show T1NN`, `--create --wave W --topic N` exists but no card is created by this plan).

**Builder line:** 4 of 14 cards on t3-agy (T158 SOP skills, T159 mode control, T165 recommendation and order cards, T166 Audit tab) = 0.29; every other card on t3-claude (core/Go, e2e, the contracts card, the pane gate, the mode store, the overlord services and both wiring cards). `check()` asserts the share (0.25 to 0.35) and that no agy card owns a core, packaging, scripts or schema file.

**Wiring line (owner 25 Nov: "several features built but never wired"):** every card carries a "WIRED AT" line naming its call path from `aux-node/src/main.ts` (startPanes, startServices -> startFleet / startMissions) or fleetd; `check()` fails a card without one. T163 and T164 prove the wiring through the real start functions, T168 proves a mode change end to end from the overlord route to a refused act on a minion and greps that no `STUB(T155..T168)` marker is left; T167 proves each mode on the live e2e009 rig.

## Size
**31 points, 14 cards** (new stories E37-S01..S05, 34 points as written in the PRD; 6 points of built credit; 3 points for the live e2e scenarios). Core estimate 40 lines (caps 50): at the x2 overrun 80 on top of 42,222 today (Windows count, `bash scripts/core_size.sh` at 0240d18) = 42,302 of the 45,000 ceiling.

| Wave | Cards | Points | What |
|---|---|---|---|
| 13.0 | T155 | 0 | shared contracts, stubs (marked STUB(T1NN)), wire files called from fleet.ts and missions.ts, route stubs (one card, first, alone) |
| 13.1 | T156-T162 (7) | 20 | mode store and API, pane mode gate and observations, SOP skills, mode control, recommendations and order grouping, Advisor correlation, audit read side |
| 13.2 | T163-T166 (4) | 8 | minion wiring, overlord wiring, recommendation and order cards, Audit tab |
| 13.3 | T167-T168 (2) | 3 | e2e009 one subtest per mode plus audit on the live rig; finish (stub grep, end-to-end wiring test, flags, owner guide) |

## Evidence (current-state map, main 0240d18, 25 Nov)
Method as in sprints 11 and 12: `trail ask`, grep, and opening the named files. Points count only what the code does not do yet.

**Already built (reused, not re-counted):**

| Piece | Evidence |
|---|---|
| Approvals for irreversible pane acts | the driver classifies every act SAFE / APPROVAL / BLOCKED (`aux/packages/pane/src/driver/actions.ts:712-800`); APPROVAL calls `onApproval`, `PaneActor.approve` escalates broker `app.act` and consumes the approval once, bound to the digest (`pane/src/controller/act.ts:330-396`), waiting at most 120 s (`act.ts:25`, core TTL fixed at 120 s `core/internal/broker/appact.go:18`); `app.act` accepts class `none` (`appact.go:39`), so an Operator confirmation of a reversible act needs no core change |
| Approval card, expiry, approve from the overlord | Approvals page and two-tap card (sprint 11, `mission/static/tabs-approvals.mjs`, `mission/src/ops/approvals.ts`), `approval_expired` (E29-S02); the overlord canvas approve route forwards to the owning minion (`core/internal/fleetd/canvas.go:284,324`, live.lease `decide_approval`, bccc932) |
| Risk ladder T0..T3 | `aux/packages/skills/src/risk.ts` classifier and the core refusal `core/internal/fleetd/change_guard.go` (T136). Not a trust-mode mechanism (it governs self-change); unchanged |
| Take over / hand back | lease ops take_over, hand_back, pause, resume (`core/internal/fleetd/canvas.go:179`), the agent may act only under an agent lease (`act.ts:178`), a lease change aborts a running act (`act.ts` constructor) |
| Emergency Stop, node and fleet | `stop.status/set/clear` (`core/internal/api/api.go:171-173`), fleet fan-out `core/internal/fleetd/stop_fleet.go` (T122), Stop control `mission/static/stop.mjs` |
| Mission plan review before start | a mission is `planned` until the owner starts it (`mission/src/store/states.ts`, `plan/fanout.ts:75`), review panel `mission/static/mission.mjs:220` |
| Mission chat steer | `POST /mission/api/<id>/chat` to a minion's running task sends `task.steer` (`mission/src/chat/api.ts:134`), runner steer (`mission/src/runner/run.ts:234`), `turn.steer` reaches the next model call (`agent-runtime/src/loop.ts`, 0240d18); e2e009 S5 asserts the steer |
| Mission change approval card | `change:` chat approval messages and the renderer registry (`mission/static/change-card.mjs:32,426`), decide through the chat action route (`mission/src/chat/api.ts:155`) |
| Hash-chained ledger replicated to the overlord | hash chain (`core/internal/ledger`, `core/internal/audit/audit.go`); minion events arrive as imported events with their node_id, seq and hash (`core/internal/fleetd/replicate_wire.go`, `ledger/import.go`, c034372); `ledger.query`, `ledger.verify` open to the aux principal, `audit.export` admin only (`core/internal/api/api.go:117-123`, `api/audit.go:199`); `pane_action` carries mission_id and task_id (`pane/src/controller/core.ts:35-48`, bcf0cd0) |

**Missing (counted):**

| Story | PRD (new) | Now | Evidence |
|---|---|---|---|
| E37-S01 mode per mission and minion, ledgered, shown | 8 | **7** (-1) | no mode anywhere in the mission store or fan-out (grep `mode`, `advisor`, `supervisor` in `mission/src/store`, `plan/fanout.ts`: none); no fleet kind to push one (`schema/v1/fleet/kinds.json` has 38 kinds, none for it); no UI. Credit 1: the mission store is already a ledger replay (a new event projects with no new store) and the page and side panels already have header slots and a tab shell. Store and API 3 (T156), control and chips 2 (T159), minion and overlord wiring 1 + 1 (T163, T164) |
| E37-S02 Advisor | 8 | **7** (-1) | nothing refuses an act by policy other than BLOCKED (`actions.ts:730`); no recommendation event or card; no overlord turn over findings across minions. Credit 1: the human executes on the same canvas through the existing take-over lease, and Mark done reaches the agent through the existing steer. Gate draft path 1 (T157), recommendations 2 (T160), correlation 2 (T161), wiring 1 (T163), card 1 (T165) |
| E37-S03 Operator | 8 | **5** (-3) | the approval flow exists end to end (above); what is missing is asking for reversible acts (the driver asks only for APPROVAL), one confirmation per pane batch, and grouping a mission's pending rows into one order card. Credit 3: escalation, single use, expiry, the approve route to the minion. Gate 2 (T157), order grouping 1 (T160), wiring 1 (T164), card 1 (T165) |
| E37-S04 Supervisor | 5 | **4** (-1) | no SOP notion (grep `sop` in `aux/packages`: none). Credit 1: the override controls exist (take over, Stop, steer); only "Switch to Operator" and the strip are new. Gate 1 (T157), SOP skills 2 (T158), override strip 1 (T159) |
| E37-S05 audit-ready mission ledger | 5 | **5** | an agent snapshot or screenshot appends nothing (only `pane_opened`, `pane_closed`, `pane_action`, `lease_change`: `pane/src/controller/pane.ts:106,143,176`, `act.ts:423,444`); no mission-scoped audit view (no `audit` in `mission/static` or `canvas/static`); `ledger.query` cannot filter by mission (filters: actor, types, agent, session, time; `core/internal/api/audit.go:23-33`), so aux filters by payload. Observations 1 (T157), read side 2 (T162), tab 2 (T166) |
| e2e009 trust modes | not counted | **+3** (new) | no scenario exercises a mode (all of it is new); one subtest per mode and the audit read on the live rig, the scripted model, testdata SOP, runners (T167). As E2E-CHG in sprint 12 |

Net: 34 - 6 + 3 = **31**. The six already-built rows are reused unchanged; no story is fully built.

**Found while mapping (not counted, recorded for the orchestrator):** the mission chat's Approve on a pane approval message calls `approvals.decide` on the overlord core (`aux-node/src/missions.ts:312-315`), which is admin-only (`core/internal/api/api.go:133`) and only knows the overlord's own broker, while a minion's request lives on the minion broker (only the canvas route forwards, `canvas.go:324`). So that button probably does not decide a minion's pane approval today (not verified live: e2e009 S5 only checks that Approve and Deny are offered). The Operator order card therefore posts each row to `POST /canvas/approvals/<id>` with its node, the route the canvas uses (T164, T165). Fixing the old per-request chat button is outside this sprint; one line in the owner report.

## Decisions taken for the build (no owner input needed; recorded)
- D1. Modes govern acts in the app pane only (the deck's "orders on consoles"); an agent's shell, file and HTTP tools keep the existing policy.
- D2. Read-only pane kinds (snapshot, screenshot, scroll, wait) run in every mode; navigate is a state change (it changes what the console shows), so Advisor drafts it and Operator confirms it.
- D3. In Operator mode an irreversible act needs ONE confirmation (the E16-S05 approval is the mode's confirmation), never two.
- D4. A pane batch in Operator mode is confirmed once before its first step; the order card groups the pending rows of a mission across minions, and new rows join the open card. No order id is threaded through tasks (prototype).
- D5. A mode change applies from the next act; pending confirmations stay until decided or expired; a running act finishes its one step.
- D6. Advisor recommendations from the pane are minion ledger events that reach the overlord by replication (no new fleet kind); the correlation turn runs on the overlord only in advisor missions, debounced 30 s, at most 3 recommendations per turn.
- D7. SOPs are skills (`sop_allow` frontmatter), found on the overlord (its agents' skills and fleet-memory skill items); the mode event inlines the resolved entries. A malformed SOP is invalid, never wider.
- D8. The audit view verifies the overlord chain (`ledger.verify`) and shows each imported minion event's own hash; verifying a minion chain from the overlord is E22-S03 (release 2).
- D9. e2e009 scenarios 1 to 6 keep today's behaviour: the rig sets `[mission] default_mode = "supervisor"` with an SOP that allows every state-changing kind and no irreversible class (T156), so irreversible acts still ask as S5 expects; the new subtests switch modes explicitly (T167).
- D10. Mode confirmations wait the existing 120 s (core `app.act` TTL); an expired confirmation fails the step like today (silence is never yes). No new timeout setting.

## Owner questions (need the owner before wave 1; the build starts on the recommended answers if he says "start")
1. **Default mode for a new mission.** Recommended: **Operator** (the deck's middle rung; nothing changes the app without your tap until you choose Supervisor). Alternatives: Advisor (safest; agents never act until you raise it), or Supervisor (closest to today, but with no SOP named everything asks anyway). Set per install in `[mission] default_mode`.
2. **Irreversible acts inside an SOP in Supervisor mode.** Recommended: **run without asking only when the SOP entry names that class** (`irreversible: [send]`); otherwise they still ask. Alternative: everything inside an SOP runs, irreversible included (fewer taps, matches "too much safeguards", but an SOP written for "acknowledge" could then also pay or delete).
3. **Sprint size.** Sprint 13 is **31 points** against the ~48-point norm. Recommended: **keep 31**: sprint 12's live e2e009 fixes are still landing (10 of the 12 commits since T154 are fixes and e2e harness work) and the first live run of the modes will need room. Alternative: pull E24-S08 Windows as overlord (5) or E18-S01 traces (5) forward from sprint 14.

## Orchestrator work (0 points; every live run is here, none in a card's accept line)
- O13a before wave 0: sprint 12 closed, e2e009 S1 to S6 green on main (Linux), `bash scripts/core_size.sh` re-measured (plan numbers: 42,222 at 0240d18); owner questions 1 to 3 answered.
- O13b after wave 1: e2e009 S1 to S6 still green with the T156 rig default (supervisor + allow-all SOP) before any enforcement is wired.
- O13c after wave 2: desktop screenshots of the mode control, a recommendation card, an order card with two rows and the Audit tab (headless Chromium, vision check against S20, S41 and S11); one manual run on the demo pair: a mission in Advisor on ryzen, one recommended action, Mark done.
- O13d after wave 2: re-check the found issue above (chat Approve on a minion's pane approval) in one live click; report it.
- O13e after wave 3: `bash scripts/e2e009.sh` (Linux lane, trust-mode subtests on), log `docs/e2e009-linux.txt`; `bash scripts/e2e009-win.sh` with ryzen as minion for M2 (the order card's confirmation on a Windows minion); then the owner's exit test (spec 012 scenario 7).

## Risks
- **e2e009 is not green on record yet.** `docs/e2e009-linux.txt` is an unfinished run and the Windows log fails the Defender check; the trust-mode subtests run after S1 to S6, so they inherit any S1 to S6 failure. Mitigation: O13a; the subtests are separate functions that can be run with `--run` once S1 to S6 pass.
- **The rig default hides Operator from S1 to S6.** If T156's allow-all SOP is not staged where the overlord aux reads skills, S3 waits for confirmations and fails after wave 2. Mitigation: O13b runs before enforcement lands; T156's card names the risk.
- **Replication delay for Advisor cards.** Recommendations travel by ledger replication; with the default push period a card can appear seconds after the refused act. Acceptable for the prototype; T167 waits up to 20 s.
- **Many taps in Operator.** Every state change waits up to 120 s for a tap. That is what the mode means; the order card and the batch confirmation are the mitigation, and Supervisor is the answer for routine work.
- **Contracts card is big** (41 owned paths, 8 items). It is stubs, schemas and wiring points only, like T135; its accept line runs the four aux suites and api_compat so wave 1 starts from green.
