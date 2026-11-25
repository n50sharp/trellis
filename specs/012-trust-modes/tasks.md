# Tasks 012, sprint 13: the three trust modes, Advisor, Operator, Supervisor (each task = one factory card; builder per card: t3-claude, except the self-contained aux/UI cards T158, T159, T165 and T166 on t3-agy, share 0.29; owner standing order "mostly claude, some agy"). Desktop only (owner 24 Nov).

Points count only what the code does not do yet (`plan.md` "Evidence"). Core lines are first-party non-test Go
lines in trellisd (estimate / hard cap = estimate plus 25 percent). Totals come from
`../../scripts/s13_trust_cards.py --totals`; do not edit them by hand. Card bodies: `s13_trust_cards.py --show <id>`.
The script is a dry-run draft (`--dry`); `--create --wave <w> --topic <t>` exists but no card is created by this
plan. Card ids start at T155 (T135-T154 are sprint 12, `specs/011-mission-changes-code/tasks.md`). Every accept line
runs on the Linux box: no pwsh, signtool, ssh, lxc or Windows host; the live runs are the orchestrator list in
`plan.md` (O13b to O13e). Every card carries a WIRED AT line: where its code is reached from on the real entry point
(`aux/packages/aux-node/src/main.ts` -> startPanes / startServices -> startFleet / startMissions, or fleetd).
UI cards follow the mockups in `/home/ngom/fleet-workspaces/trellis-harness/docs/ux/` (S20-mission-console for the
mode control, S41-approvals for the cards, S11-observability for the Audit tab) else the S30 look. Any website may be
opened (no approved-site list).

## Wave 0 item list (card T155, first and alone; the orchestrator verifies and merges it before wave 1)
1. Events `mission_mode_set`, `mission_recommendation`, `mission_recommendation_done`, `pane_observed`; optional
   `mode`, `mode_rule` and result `drafted` on `pane_action`; optional `mission_id`, `task_id` on `pane_opened` and
   `lease_change` (schema, `events.go` PayloadFields, aux-sdk union).
2. Fleet kind `mission.mode` (table below) in `schema/v1/fleet/kinds.json` + `payloads/mission.mode.json`, the
   embedded copies under `core/internal/fleet/schema/`, the envelope known-kind table.
3. Pane: error code `mode_drafted`; types `ActInfo`, `ModeDecision`, `ModeGate`; `PaneDriverOptions.modeGate`;
   `LivePaneController.setModeGate`; stub `modeDecision`; the EventCtx stamp also on `pane_opened`, `lease_change`,
   `pane_observed`.
4. Skills stubs `parseSopSkill`, `sopMatch`; mission stubs in `src/trust/` (list below); `setTrustProjector` hook in
   `chat/project.ts`; route stubs in `web/routes.ts` (503 until the trust service is set).
5. aux-node `wire_trust_minion.ts` (called from fleet.ts, minion branch, with the pane controller from main.ts) and
   `wire_trust_overlord.ts` (called from missions.ts), both no-ops; `[mission] default_mode` / `default_sops` in
   config.ts.
6. `schema/v1/aux-api.json` entries for the five routes (implemented false).
7. Static stubs `mode.mjs`, `recommend-card.mjs`, `confirm-card.mjs`, `audit-tab.mjs` imported by `ops.mjs`;
   `#mode-slot` in `index.html`; `sidepanel.mjs` calls `renderModeChip`.
8. Every stub carries the marker comment `STUB(T1NN)` naming its card; T168's accept greps that none is left.

## Test files owned by later cards (T155 must not create them except its own; each card's accept line checks for its own)
`aux/packages/mission/src/trust/{modes,api}.test.ts` (T156); `aux/packages/pane/src/controller/{trust,observe}.test.ts`,
`aux/packages/pane/src/driver/mode_gate.test.ts` (T157); `aux/packages/skills/src/sop.test.ts`, `docs/sop-skill.md` (T158);
`aux/packages/mission/static/mode.test.mjs`, `aux/packages/mission/src/trust/mode.static.test.ts` (T159);
`aux/packages/mission/src/trust/{recommend,orders}.test.ts` (T160); `aux/packages/mission/src/trust/correlate.test.ts` (T161);
`aux/packages/mission/src/trust/audit.test.ts` (T162); `aux/packages/aux-node/src/wire_trust_minion.test.ts` (T163);
`aux/packages/aux-node/src/wire_trust_overlord.test.ts` (T164); `aux/packages/mission/static/trust-cards.test.mjs`,
`aux/packages/mission/src/trust/cards.static.test.ts` (T165); `aux/packages/mission/static/audit-tab.test.mjs`,
`aux/packages/mission/src/trust/audit.static.test.ts` (T166); `core/e2e/e2e009/trust_modes_test.go` (T167);
`aux/packages/aux-node/src/trust_wiring.test.ts`, `docs/trust-modes.md` (T168). T155's own:
`schema/v1/fleet/payloads/mission.mode.json`, `aux/packages/mission/src/trust/stubs.test.ts`.

## Contracts (final for this sprint)

### Modes
`mode`: `"advisor" | "operator" | "supervisor"`. Effective mode of a minion in a mission = its override, else the
mission's. A pane without a mission stamp has no mode (today's behaviour). The act rule is spec.md design decision 3.

### Fleet kind (origin X, scope `work`; O2M on the durable CMD stream like task.assign)
| Kind | Direction | Subject | Payload |
|---|---|---|---|
| `mission.mode` | O2M | `trellis.v1.m.<id>.cmd.mission.mode` | `{mission_id, minion, mode, sop_names: string[], sop_allow: SopEntry[], set_by, at, seq}` (seq = the ledger seq of the mission_mode_set, so a minion keeps the newest) |

The task body of a mission task (task.assign `body`, aux-owned JSON) gains `mode` and `sop_allow` (effective for the
assignee at fan-out).

### Events (producer in brackets)
- `mission_mode_set` [overlord aux] `{mission_id, scope: "mission"|"minion", minion?, from: mode|null, to: mode|null (null = minion override removed), sops?: [{name, version, allow: SopEntry[]}], by, at}`
- `mission_recommendation` [minion aux pane controller, or overlord aux correlator] `{rec_id, mission_id, task_id?, minion, pane_id?, kind?, label?, origin?, text, why?, source: "pane"|"correlate"}`
- `mission_recommendation_done` [overlord aux] `{rec_id, mission_id, outcome: "done"|"dismissed", by, note?}`
- `pane_observed` [minion aux pane controller] `{pane_id, kind: "snapshot"|"screenshot", origin, frame_hash?, nodes?, mission_id?, task_id?}`
- `pane_action` gains optional `mode`, `mode_rule` (`"advisor_draft"|"operator_confirm"|"operator_fallback"|"sop:<name>"`) and result `"drafted"`; `pane_opened` and `lease_change` gain optional `mission_id`, `task_id`.

### Pane hook (aux/packages/pane)
```
type ActInfo = {kind, label?, origin, irreversible: boolean, irreversible_class, state_changing: boolean, batch_index?, mission_id?, task_id?}
type ModeDecision = {decision: "allow" | "confirm" | "draft", rule: string}
type ModeGate = (act: ActInfo) => ModeDecision
modeDecision({mode: Mode | null, act: ActInfo, sop: {hit: boolean, sop?: string, entry?: SopEntry}}): ModeDecision
LivePaneController.setModeGate(gate: ModeGate | null): void
```
Error code `mode_drafted` (pane and driver error code lists).

### SOP skill (frontmatter of a SKILL.md)
```
sop_allow:
  - app_origins: ["https://console.example.test"]   # optional; exact or *.host wildcard; absent = any app of the mission
    kinds: [click, type, select, key, navigate]      # required
    labels: ["Refresh", "Acknowledge*"]               # optional; case-insensitive glob on the target's accessible label
    irreversible: [send]                              # optional; irreversible classes this entry covers
```
`SopEntry = {app_origins?: string[], kinds: string[], labels?: string[], irreversible?: string[]}`;
`parseSopSkill(skill): {name, description, version, allow: SopEntry[]} | null` (throws with a reason on a malformed
entry); `sopMatch(sops: {name, allow}[], act: ActInfo): {hit: true, sop, entry} | {hit: false}`.

### Aux signatures (stubs in T155, bodies by the named card)
- pane: `modeDecision` (T157).
- skills: `parseSopSkill`, `sopMatch` (T158).
- mission: `createModes({append, missions, resolveSops, push, defaults, now})`, `handleMode(deps, req, res)` (T156);
  `createRecommendations({append, steer, now})`, `handleRecommendation(deps, req, res)`, `createOrderGrouping()` (T160);
  `createCorrelator({runTurn, recent, modeOf, append, now})` (T161); `handleAudit({query, verify, missions, tasks}, req, res)` (T162);
  `setTrustProjector(fn | null)` in chat/project.ts (T155, used by T164).
- aux-node: `wireTrustMinion({port, paneController, onError}): Disposer` (T163), `wireTrustOverlord({port, append, router, missions, tasks, chat, config, onError}): Disposer` (T164).

### Node config (aux config, optional)
```
[mission]
enabled = true
default_mode = "operator"        # advisor | operator | supervisor (owner question 1)
default_sops = []                # SOP skill names used when a mission starts in supervisor without naming any
```

### Audit categories (T162)
| Category | Kinds (kept when they belong to the mission) |
|---|---|
| observations | `pane_observed`, `pane_opened`, `pane_closed` |
| orders | `mission_created`, `mission_planned`, `mission_state_change` by a human, `mission_msg` by a human, `task_assigned`, `approval_decided` approve by a human, `mission_recommendation`, `mission_recommendation_done` |
| overrides | `mission_mode_set`, `lease_change` to or from human, `steer`, `stop_set`, `stop_cleared`, `approval_decided` deny, `approval_expired` |
| executions | `pane_action` (every result, with mode and mode_rule) |

## HTTP shapes (final for this sprint)
Aux, through the `/mission/` proxy (owner-only by the core, as in sprints 11 and 12):
- `GET /mission/api/<id>/mode` -> `{mission_id, mode, sops: [{name, version}], set_by, set_at, minions: [{minion, mode, override: boolean, sops}], counts: {sop_acts_5m, pending_confirmations, open_recommendations}}`.
- `POST /mission/api/<id>/mode {mode, scope?: "mission"|"minion", minion?, sops?: string[]}` -> `{ok: true, event_id, from, to}`; mode null with scope minion removes the override. One click, no confirm step.
- `GET /mission/api/sops` -> `{sops: [{name, description, version, entries: number, valid: boolean, reason?}]}`.
- `POST /mission/api/<id>/recommendations/<rec_id>/<done|dismiss> {note?}` -> `{ok: true}`.
- `GET /mission/api/<id>/audit?category=observations|orders|overrides|executions&since=&until=&format=json|csv` -> `{mission_id, verified: {ok, head_seq, checked_at}, rows: [{category, ts, seq, node_id, imported, actor, kind, summary, mode?, mode_rule?, hash}], has_more}` (CSV: the same columns with a header line).
- Order confirmation: the browser posts the existing core route `POST /canvas/approvals/<request_id> {decision: "approve"|"deny", node}` once per row of the `order:<mission_id>:<n>` card. No new decide path.
- Unchanged and read: `GET /mission/api/<id>/chat`, `GET /mission/api/kanban`, SSE `/mission/api/stream`, `/ops/stop`.

## Wave 13.0 (contracts, first)
- [ ] T155 [claude] 0 pts, ~40 core lines: contracts, stubs, wiring points (item list above)

## Wave 13.1 (parallel, disjoint files)
- [ ] T156 [claude] 3 pts: overlord mode store, mode API, default mode, SOP names resolved, mode in the task body, e2e rig default (E37-S01 3)
- [ ] T157 [claude] 5 pts: pane mode gate (advisor drafts, operator confirms, supervisor runs SOP acts), pane batch confirmed once, pane_observed (E37-S02 1, E37-S03 2, E37-S04 1, E37-S05 1)
- [ ] T158 [agy] 2 pts: SOP skills: format, parser, matcher, doc (E37-S04 2)
- [ ] T159 [agy] 3 pts: mode control, per-minion overrides, SOP picker, side panel chips, override strip (E37-S01 2, E37-S04 1) - S20
- [ ] T160 [claude] 3 pts: recommendations (card message, done / dismiss, steer) and order grouping (E37-S02 2, E37-S03 1)
- [ ] T161 [claude] 2 pts: Advisor correlation turn across the mission's consoles (E37-S02 2)
- [ ] T162 [claude] 2 pts: mission audit read side, chain check, CSV / JSON (E37-S05 2)

## Wave 13.2 (wiring and the cards)
- [ ] T163 [claude] 2 pts: minion wiring, ModeGate on the real pane controller (E37-S01 1, E37-S02 1)
- [ ] T164 [claude] 2 pts: overlord wiring, mission.mode push, projectors, routes (E37-S01 1, E37-S03 1)
- [ ] T165 [agy] 2 pts: recommendation card and order card, Confirm all in one tap (E37-S02 1, E37-S03 1) - S41
- [ ] T166 [agy] 2 pts: Audit tab with filters, chain line, export (E37-S05 2) - S11

## Wave 13.3 (live proof and finish)
- [ ] T167 [claude] 3 pts: e2e009 subtests M1 Advisor, M2 Operator, M3 Supervisor, M4 Audit on the live rig; runners with `--dry` (E2E-TRUST 3)
- [ ] T168 [claude] 0 pts: no stub left (grep), end-to-end wiring test from main.ts, implemented flags, owner guide

## Orchestrator (0 points; details in `plan.md`)
- [ ] O13a before wave 0: sprint 12 closed, e2e009 S1 to S6 green, core size re-measured, owner questions answered
- [ ] O13b after wave 1: e2e009 S1 to S6 still green with the rig default
- [ ] O13c after wave 2: screenshots (S20, S41, S11), one manual Advisor run on the demo pair
- [ ] O13d after wave 2: live re-check of the chat Approve on a minion's pane approval (plan.md "Found while mapping")
- [ ] O13e after wave 3: e2e009 Linux lane with the trust-mode subtests, Windows lane for M2; then the owner's exit test (spec 012 scenario 7)

## Accept dry-run (25 Nov, main 0240d18)
`check()` parses all 14 cards with fctl's own `run_card.parse_card_fields` / `resolve_repo` (`--dry`: repo ok, owns count, accept ends
`accept-ok`), asserts no accept line names pwsh, signtool, ssh, lxc or a `.ps1`, every runner appears only with `--dry`, owns are disjoint
within each wave, wave 0 owns every stub file a later card fills, every card names its wiring on the real entry point, no phone or
narrow-screen text, no known app name or origin, and the core projection stays under the ceiling. Each full accept line fails at its own
`test -f` until the card has written its tests. With the `test -f` prefixes removed, the aux and tooling parts pass on a clean main:
`pnpm install --frozen-lockfile`, `pnpm --filter` test for pane, skills, mission and aux-node (all exit 0), `gofmt -l e2e` and `go vet` of
`./e2e/e2e009/` with the e2e and privileged tags on Linux and GOOS=windows (0), `bash scripts/e2e009.sh --dry` (0), `scripts/api_compat.py` (OK)
and T168's stub grep (0: no marker on main). The core `GOACC` part of T155 is the chain `scripts/ci.sh` and the sprint-12 cards ran; not
re-run here (no core code changes in this kit).

## Totals (from `s13_trust_cards.py --totals`)

| Card | Wave | Builder | Points | Stories | Core lines (est / cap) | Mockup |
|---|---|---|---|---|---|---|
| T155 | 13.0 | t3-claude | 0 | contracts | 40 / 50 | - |
| T156 | 13.1 | t3-claude | 3 | E37-S01 3 | 0 / 0 | - |
| T157 | 13.1 | t3-claude | 5 | E37-S02 1, E37-S03 2, E37-S04 1, E37-S05 1 | 0 / 0 | - |
| T158 | 13.1 | t3-agy | 2 | E37-S04 2 | 0 / 0 | - |
| T159 | 13.1 | t3-agy | 3 | E37-S01 2, E37-S04 1 | 0 / 0 | S20-mission-console.html |
| T160 | 13.1 | t3-claude | 3 | E37-S02 2, E37-S03 1 | 0 / 0 | - |
| T161 | 13.1 | t3-claude | 2 | E37-S02 2 | 0 / 0 | - |
| T162 | 13.1 | t3-claude | 2 | E37-S05 2 | 0 / 0 | - |
| T163 | 13.2 | t3-claude | 2 | E37-S01 1, E37-S02 1 | 0 / 0 | - |
| T164 | 13.2 | t3-claude | 2 | E37-S01 1, E37-S03 1 | 0 / 0 | - |
| T165 | 13.2 | t3-agy | 2 | E37-S02 1, E37-S03 1 | 0 / 0 | S41-approvals.html |
| T166 | 13.2 | t3-agy | 2 | E37-S05 2 | 0 / 0 | S11-observability.html |
| T167 | 13.3 | t3-claude | 3 | E2E-TRUST 3 | 0 / 0 | - |
| T168 | 13.3 | t3-claude | 0 | finish | 0 / 0 | - |
| **Total** | | | **31** | | **40 / 50** | |

| Story | PRD points | Plan points | Points left (cards) |
|---|---|---|---|
| E37-S01 | 8 | 7 | 7 |
| E37-S02 | 8 | 7 | 7 |
| E37-S03 | 8 | 5 | 5 |
| E37-S04 | 5 | 4 | 4 |
| E37-S05 | 5 | 5 | 5 |
| E2E-TRUST | 0 | 3 | 3 |
| **Total** | **34** | **31** | **31** |

- wave 13.0: 1 cards (T155), 0 points, 40 core lines
- wave 13.1: 7 cards (T156, T157, T158, T159, T160, T161, T162), 20 points, 0 core lines
- wave 13.2: 4 cards (T163, T164, T165, T166), 8 points, 0 core lines
- wave 13.3: 2 cards (T167, T168), 3 points, 0 core lines
- builders: 4 of 14 cards on t3-agy (T158, T159, T165, T166), share 0.29
- points: 31 (PRD E37 34 points as new CE estimates; built credit E37-S01 -1, E37-S02 -1, E37-S03 -3, E37-S04 -1; new E2E-TRUST +3 for the live e2e009 scenario per mode)
- core: estimate 40 (caps 50), at x2.0 80; now 42222, projected 42302 of ceiling 45000
- deferred: none
