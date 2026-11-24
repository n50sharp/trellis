# Tasks 011, sprint 12: the mission changes its own code, Windows permanent, Telegram (each task = one factory card; builder per card: t3-claude, except the self-contained aux cards T138, T141, T142, T147, T150 and T151 on t3-agy, share 0.30; owner standing order "mostly claude, some agy"). Desktop only (owner 24 Nov).

Points count only what the code does not do yet (`plan.md` "Recounts"). Core lines are first-party non-test Go
lines in trellisd (estimate / hard cap = estimate plus 25 percent). Totals come from
`../../scripts/s12_change_cards.py --totals`; do not edit them by hand. Card bodies: `s12_change_cards.py --show <id>`.
The script is a dry-run draft (`--dry`); `--create --wave <w> --topic <t>` exists but no card is created by this
plan. Card ids start at T135 (T121-T134 are sprint 11, `specs/010-ops-setup/tasks.md`). Every accept line runs on the
Linux box: no pwsh, signtool, ssh or Windows host; the Windows-only proofs are the orchestrator list in `plan.md`
(O12c, O12e). UI cards follow the mockups in `/home/ngom/fleet-workspaces/trellis-harness/docs/ux/` (S05-self-change-review,
S41-approvals for the two-tap pattern) else the S30 look. Any website may be opened (no approved-site list).

## Wave 0 item list (card T135, first and alone; the orchestrator verifies and merges it before wave 1)
1. Fleet kinds `memory.propose`, `memory.pull`, `memory.items`, `change.propose` (table below) in
   `schema/v1/fleet/kinds.json` + `payloads/<kind>.json`, the embedded copies under `core/internal/fleet/schema/`, the
   envelope known-kind table (`memory.items` added).
2. Events `mission_capability_gap`, `mission_change`, `memory_proposed`, `memory_decided`, `gate_report`; optional new
   fields on `change_proposed` / `change_decided` (schema, `events.go` PayloadFields, aux-sdk union).
3. Core hooks: `core/internal/api/gate.go` (`GateService`, `Server.Gate`, `gate.run` / `gate.report` answer
   E_UNAVAILABLE while nil, shapes in `core-api.json`), `Server.CheckChange`, `fleetd.CheckChange` stub,
   `serveGate` stub wired in `main.go`.
4. Aux stubs with final signatures (list below), exported from each package index.
5. aux-node wiring files `wire_fleetmem.ts`, `wire_changes_minion.ts`, `wire_changes_overlord.ts`, `wire_notify.ts`
   (no-ops), the `change:` routing in the chat `ApprovalsPort`, `[notify]` / `[changes]` config parsing.
6. `schema/v1/aux-api.json` entry `GET /mission/api/changes` (implemented false).
7. `static/change-card.mjs` stub imported by `ops.mjs`.
8. `changeSliceLanded()` in e2e009 becomes the env switch `TRELLIS_E2E_CHANGE_HALF` (default off here).

## Test files owned by later cards (T135 must not create them except its own three; each card's accept line checks for its own)
`core/internal/fleetd/change_guard_test.go`, `aux/packages/skills/src/risk.test.ts` (T136); `core/internal/gate/gate_test.go`,
`core/cmd/trellisd/serve_gate_test.go` (T137); `aux/packages/skills/src/gate.test.ts` (T138); `aux/packages/memory/src/{redact,propose,pull}.test.ts`
(T139); `aux/packages/fleet/src/fleetmem/store.test.ts`, `aux/packages/aux-node/src/wire_fleetmem.test.ts` (T140);
`aux/packages/skills/src/driver.test.ts`, `docs/app-driver-skill.md` (T141); `aux/packages/mission/src/notify/{telegram,router}.test.ts` (T142);
`scripts/test_install_service.py` (T143); `core/cmd/trellisd/doctor_sign_test.go`, `scripts/test_sign_windows.py` (T144);
`aux/packages/fleet/src/minion/change.test.ts`, `aux/packages/aux-node/src/wire_changes_minion.test.ts` (T145);
`aux/packages/fleet/src/changes/{intake,decide}.test.ts`, `aux/packages/aux-node/src/wire_changes_overlord.test.ts` (T146);
`aux/packages/skills/src/adopt.test.ts` (T147); `aux/packages/mission/src/gap/gap.test.ts` (T148);
`aux/packages/mission/src/changes/{api,rollout}.test.ts` (T149); `aux/packages/mission/static/change-card.test.mjs`,
`aux/packages/mission/src/changes/card.static.test.ts` (T150); `aux/packages/aux-node/src/wire_notify.test.ts` (T151);
`core/e2e/e2e009/change_half_test.go` (T152); `scripts/winperm-win.sh`, `docs/windows-permanent.md` (T153);
`docs/changes.md`, `docs/notify.md` (T154). T135's own: `schema/v1/fleet/payloads/memory.items.json`,
`core/internal/api/gate_test.go`, `aux/packages/mission/src/stubs.test.ts`.

## Contracts (final for this sprint)

### Fleet kinds (all origin X, scope `work`; origin X = aux-originated, relayed by the core; subjects as docs/spec/05-design.md section 4, the M2O ones are one-way: no reply is sent, the overlord answers with `memory.items`)
| Kind | Direction | Subject | Payload |
|---|---|---|---|
| `memory.propose` | M2O | `trellis.v1.m.<id>.req.memory.propose` | `{proposal_id, item_id, text, sensitivity: "public"\|"internal", scope: "fleet", source_event_ids: string[]}` |
| `memory.pull` | M2O | `trellis.v1.m.<id>.req.memory.pull` | `{since_version: integer >= 0}` |
| `memory.items` | O2M | `trellis.v1.m.<id>.cmd.memory.items` | `{version, more?: boolean, items: [{item_id, version, kind: "lesson"\|"skill", text?, skill?: {name, files: [{path, content}]}, proposal_id, approved_by, valid_from, supersedes?}], mission_id?}` (at most 200 items per message, `more` true when the rest follows on the next pull) |
| `change.propose` | M2O | `trellis.v1.m.<id>.req.change.propose` | `{proposal_id, tier: "T1", kind: "skill"\|"prompt"\|"config", name, files: [{path, content}] (64 KiB total), diff, rationale, summary?, source_event_ids, gate_report_ref, candidate_hash, mission_id?, task_id?, need?}` |

### Events (producer in brackets)
- `mission_capability_gap` [overlord aux] `{mission_id, task_id?, need, source: "planning"|"task", minion?}`
- `mission_change` [overlord aux] `{mission_id, proposal_id, tier, decision: "approved"|"rejected", approved_by, note?, version?}`
- `memory_proposed` [minion aux] `{proposal_id, item_id, text, sensitivity, source_event_ids}`; `memory_decided` [overlord aux] `{proposal_id, decision: "accepted"|"rejected", reason, version?}`
- `gate_report` [core] `{run_id, kind, candidate_hash, result: "pass"|"fail", checks: [{name, ok, detail}]}`
- `change_proposed` / `change_decided` gain optional `mission_id, task_id, rationale, diff_ref, source_event_ids, gate_report_ref, summary` and (decided) `decision, decided_by, note`.

### Core API (aux principal)
- `gate.run {kind: "t1"|"t2", candidate_ref}` -> `{run_id, kind, files: [{name, content, sha256}]}` (files `lint.json`
  `{name_re, max_bytes, forbid_patterns[], required_frontmatter[]}`, `prompt_snapshots.json` `{<name>: <sha256>}`, `cases.json`
  `{format: "..."}`); `gate.report {run_id, result, checks[], candidate_hash}` -> `{ok: true}`; a second report for a run is E_CONFLICT.
- Core guard `CheckChange(kind, payload)`: T0 and T1 pass; T3, T2 (this release), missing or unknown tier are refused (E_FORBIDDEN / E_BAD_REQUEST).

### Aux signatures (stubs in T135, bodies by the named card)
- skills: `classifyChange({paths, kind?}): {tier, reason}` (T136); `runT1Gate({core, candidate}): Promise<GateResult>`, `candidateHash(files)` (T138);
  `parseDriverSkill`, `driversForApp(skills, app)`, `driverPromptBlock`, `proposeDriverChange(input)` (T141);
  `createSkillAdopter({skills, runGate, optOut?, append})` (T147).
- memory: `redactForFleet(text, extraPatterns?)`, `proposeFleetMemory(deps, input)`, `createFleetPull({send, store, handlers, now})` (T139).
- fleet: `FleetMemoryStore`, `intakeMemoryProposal`, `serveMemoryPull`, `pushToNodes` (T140); `proposeT1Change`, `changeToolSpec` (T145);
  `createChanges`, `intakeChange`, `decideChange` (T146).
- mission: `createGapHandler({append, tasks, fleet, now})` (T148); `handleChanges`, `createRollout` (T149); `createNotifier`,
  `createTelegramChannel`, `parseNotifyConfig` (T142).
- aux-node: `wireFleetMemory(deps): {dispose, registerHandler(kind, fn), pullNow()}`, `wireChangesMinion`, `wireChangesOverlord`, `wireNotify`.

### Node config (aux config tables, all optional, defaults off)
```
[notify]
link_base = "http://<overlord host>:4443"      # link in a message; empty = no link
quiet_start = "22:00"                          # low-severity items are held in [start, end)
quiet_end = "07:00"
tz = ""                                        # empty = the node's zone
[[notify.rules]]                               # ordered; first match wins; default rules in T142
kind = "approval"                              # alert|approval|change|stopped (optional)
severity_min = "low"                           # low|medium|high (optional)
channel = "telegram"                           # dashboard|telegram|none
[notify.telegram]
token_file = "/etc/trellis/telegram.token"     # Trellis's own bot; or env TRELLIS_TELEGRAM_TOKEN
chat_id = "<chat id>"
[changes]
opt_out = []                                   # skill names this node never adopts from fleet memory
```

## HTTP shapes (final for this sprint)
Aux, through the `/mission/` proxy (owner-only by the core, as in sprint 11):
- `GET /mission/api/changes?mission_id=<id>&state=pending|all` -> `{changes: [{proposal_id, mission_id?, task_id?, minion, tier, what,
  summary: {files, added, removed}, gate: {result: "pass"|"fail", checks: [{name, ok, detail}]}, rationale, state:
  "pending"|"approved"|"rejected", decided_by?, note?, requested_at, rollout?: {minions_updated, minions_total}}]}` (newest first).
- Decide = the existing `POST /mission/api/<mission_id>/chat/<msg_id>/<approve|deny> {note?}` on the approval message whose
  `refs.request_id` is `change:<proposal_id>`. No new decide path.
- Unchanged and read: `GET /mission/api/<id>/chat`, `GET /mission/api/<id>/kanban`, SSE `/mission/api/stream`.

## Wave 12.0 (contracts, first)
- [ ] T135 [claude] 0 pts, ~90 core lines: contracts, stubs, wiring points (item list above)

## Wave 12.1 (parallel, disjoint files)
- [ ] T136 [claude] 3 pts, ~50 core lines: risk ladder classifier and the core T3 / T2 / unclassified refusal (E14-S01 3)
- [ ] T137 [claude] 2 pts, ~130 core lines: core gate service, gate files, `gate_report` record (E21-S01 2)
- [ ] T138 [agy] 3 pts: aux T1 gate checks (lint, cases, prompt snapshot) (E21-S01 3)
- [ ] T139 [claude] 5 pts: minion fleet memory: redaction, propose, pull, fleet items marked in recall (E13-S02 3, E13-S03 2)
- [ ] T140 [claude] 4 pts: overlord fleet memory: intake, versioned store, serve pull, wiring (E13-S02 2, E13-S03 2)
- [ ] T141 [agy] 3 pts: app drivers as skills (E16-S07 3)
- [ ] T142 [agy] 3 pts: notifier, rules, quiet hours, Telegram adapter (E29-S01 3)
- [ ] T143 [claude] 3 pts: Windows service installer at the stable path, migration, uninstall (E24-S03 3)
- [ ] T144 [claude] 3 pts, ~120 core lines: Authenticode in release.sh, doctor signature check (E24-S03 3)

## Wave 12.2 (over the wave-1 pieces)
- [ ] T145 [claude] 3 pts: minion T1 proposal and the `change_propose` tool (E14-S02 3)
- [ ] T146 [claude] 3 pts: overlord change record, gate re-run, decide, fleet-memory record (E14-S02 3)
- [ ] T147 [agy] 2 pts: adoption by pull through the skill write path (E14-S02 2)
- [ ] T148 [claude] 2 pts: mission capability gap event, build request, `needs_change` (E36-S16 2)
- [ ] T149 [claude] 3 pts: `GET /mission/api/changes`, change as chat approval message, rollout and re-issue, `mission_change` (E36-S17 3)
- [ ] T150 [agy] 2 pts: the change card (E36-S17 2) - S05
- [ ] T151 [agy] 2 pts: notifier wiring, `[notify]` config, quiet-hour flush (E29-S01 2)

## Wave 12.3 (exit test automation and finish)
- [ ] T152 [claude] 2 pts: e2e009 scenario 6 change half on, Linux and Windows lane, runners with `--dry` (E2E-CHG 2)
- [ ] T153 [claude] 2 pts: Windows permanence proof runner and doc (E24-S03 2)
- [ ] T154 [claude] 0 pts: implemented flags, owner guides (changes, Telegram, Windows setup)

## Orchestrator (0 points; details in `plan.md`)
- [ ] O12a before wave 0: sprint-11 exit test, e2e008/e2e009 green on both lanes, core size re-measured
- [ ] O12b before wave 1: `apt install osslsigncode`, certificate decision, Telegram token file and chat id
- [ ] O12c after wave 1: ryzen: test-install.ps1, install / upgrade / uninstall with the service, signed release and doctor signature check
- [ ] O12d after wave 2: change card screenshots (S05, S41), live Telegram test, quiet hours check
- [ ] O12e after wave 3: e2e009 Linux and Windows lanes with the change half, `winperm-win.sh`; then the owner's exit test (spec 011 scenario 9)

## Accept dry-run (25 Nov, main 1f591a5)
`check()` parses all 20 cards with fctl's own `run_card.parse_card_fields` / `resolve_repo` (`--dry`: repo ok, owns count, accept ends
`accept-ok`), asserts no accept line names pwsh, signtool, ssh or a `.ps1`, every runner appears only with `--dry`, owns are disjoint within each
wave, no phone or narrow-screen text, no known app name or origin, and the core projection stays under the ceiling. Each full accept line fails at its
own `test -f` until the card has written its tests. With the `test -f` prefixes removed, the aux and tooling parts pass on a clean main:
`pnpm install --frozen-lockfile`, `pnpm --filter` test for skills, memory, fleet, mission, aux-node and canvas (all exit 0), `go vet` of
`./e2e/e2e009/` with the e2e and privileged tags (0), `scripts/test_install.py`, `scripts/test_release.py` and `scripts/api_compat.py` (OK). The
core `GOACC` part is the same chain `scripts/ci.sh` and the sprint-11 cards ran; not re-run here (no core code changes in this kit).

## Totals (from `s12_change_cards.py --totals`)

| Card | Wave | Builder | Points | Stories | Core lines (est / cap) | Mockup |
|---|---|---|---|---|---|---|
| T135 | 12.0 | t3-claude | 0 | contracts | 90 / 110 | - |
| T136 | 12.1 | t3-claude | 3 | E14-S01 3 | 50 / 60 | - |
| T137 | 12.1 | t3-claude | 2 | E21-S01 2 | 130 / 160 | - |
| T138 | 12.1 | t3-agy | 3 | E21-S01 3 | 0 / 0 | - |
| T139 | 12.1 | t3-claude | 5 | E13-S02 3, E13-S03 2 | 0 / 0 | - |
| T140 | 12.1 | t3-claude | 4 | E13-S02 2, E13-S03 2 | 0 / 0 | - |
| T141 | 12.1 | t3-agy | 3 | E16-S07 3 | 0 / 0 | - |
| T142 | 12.1 | t3-agy | 3 | E29-S01 3 | 0 / 0 | - |
| T143 | 12.1 | t3-claude | 3 | E24-S03 3 | 0 / 0 | - |
| T144 | 12.1 | t3-claude | 3 | E24-S03 3 | 120 / 150 | - |
| T145 | 12.2 | t3-claude | 3 | E14-S02 3 | 0 / 0 | - |
| T146 | 12.2 | t3-claude | 3 | E14-S02 3 | 0 / 0 | - |
| T147 | 12.2 | t3-agy | 2 | E14-S02 2 | 0 / 0 | - |
| T148 | 12.2 | t3-claude | 2 | E36-S16 2 | 0 / 0 | - |
| T149 | 12.2 | t3-claude | 3 | E36-S17 3 | 0 / 0 | - |
| T150 | 12.2 | t3-agy | 2 | E36-S17 2 | 0 / 0 | S05-self-change-review.html |
| T151 | 12.2 | t3-agy | 2 | E29-S01 2 | 0 / 0 | - |
| T152 | 12.3 | t3-claude | 2 | E2E-CHG 2 | 0 / 0 | - |
| T153 | 12.3 | t3-claude | 2 | E24-S03 2 | 0 / 0 | - |
| T154 | 12.3 | t3-claude | 0 | finish | 0 / 0 | - |
| **Total** | | | **50** | | **390 / 480** | |

| Story | PRD points | Plan points | Points left (cards) |
|---|---|---|---|
| E13-S02 | 5 | 5 | 5 |
| E13-S03 | 5 | 5 | 4 |
| E14-S01 | 3 | 3 | 3 |
| E21-S01 | 5 | 5 | 5 |
| E14-S02 | 8 | 8 | 8 |
| E16-S07 | 3 | 3 | 3 |
| E36-S16 | 3 | 3 | 2 |
| E36-S17 | 5 | 5 | 5 |
| E24-S03 | 13 | 8 | 8 |
| E29-S01 | 5 | 5 | 5 |
| E2E-CHG | 0 | 0 | 2 |
| **Total** | **55** | **50** | **50** |

- wave 12.0: 1 cards (T135), 0 points, 90 core lines
- wave 12.1: 9 cards (T136, T137, T138, T139, T140, T141, T142, T143, T144), 29 points, 300 core lines
- wave 12.2: 7 cards (T145, T146, T147, T148, T149, T150, T151), 17 points, 0 core lines
- wave 12.3: 3 cards (T152, T153, T154), 4 points, 0 core lines
- builders: 6 of 20 cards on t3-agy (T138, T141, T142, T147, T150, T151), share 0.3
- points: 50 (approved plan 50: E13-S03 5 -> 4, E36-S16 3 -> 2, new E2E-CHG +2 for the e2e009 scenario 6 change half)
- core: estimate 390 (caps 480), at x2.0 780; now 41476, projected 42256 of ceiling 45000
