# Tasks 013, sprint 14: the fleet and safety tail: rules, traces, backups, signed updates, Windows as overlord, coexistence (each task = one factory card; builder per card: t3-claude, except the self-contained aux/UI cards T171, T172, T173, T184, T185 and T186 on t3-agy, share 0.29; owner standing order "mostly claude, some agy"). Desktop only (owner 24 Nov).

Points count only what the code does not do yet (`plan.md` "Evidence"). Core lines are first-party non-test Go
lines in trellisd (estimate / hard cap = estimate plus 25 percent). Totals come from
`../../scripts/s14_tail_cards.py --totals`; do not edit them by hand. Card bodies: `s14_tail_cards.py --show <id>`.
The script is a dry-run draft (`--dry`); `--create --wave <w> --topic <t>` exists but no card is created by this
plan. Card ids start at T169 (T155-T168 are sprint 13, `specs/012-trust-modes/tasks.md`). Every accept line runs on
the Linux box: no pwsh, signtool, sc.exe, ssh, lxc or Windows host; the live runs are the orchestrator list in
`plan.md` (O14b to O14g). Every card carries a WIRED AT line (where its code is reached from on the real entry point:
`aux/packages/aux-node/src/main.ts` -> startServices -> startMissions / startFleet, or `trellisd` main.go, serve and
fleetd) and an ENTRY TEST line (the test that drives it from there). Every card body says that builders cannot read
kanban comments, and tells a reworked card to supersede the learnings its rework made false (`trail note --replaces`).
UI cards follow the mockups in `/home/ngom/fleet-workspaces/trellis-harness/docs/ux/` (S06-guardrails-editor for the
Rules tab, S40-machines for the backup card and the drift view) else the S30 look.

## Wave 0 item list (card T169, first and alone; the orchestrator verifies and merges it before wave 1)
1. Events `update_offered`, `update_result`, `backup_run`, `restore_done`; optional fields on `policy_published`
   (note, rollback_of, golden, files) and `policy_applied` (result, error) (schema, `events.go` PayloadFields, aux-sdk
   union).
2. Fleet kinds `policy.bundle` (origin C, privileged) and `update.offer` (origin X) in `schema/v1/fleet/kinds.json` +
   payloads, the embedded copies under `core/internal/fleet/schema/`, the envelope kind tables.
3. Core methods `policy.check`, `policy.versions`, `release.apply`, `backup.run`, `backup.status` in
   `schema/v1/core-api.json` and the api.go method table, handled in `api/tail.go` through package stubs
   (`policy/check.go`, `release/apply.go`, `backup/backup.go`); `policy.BundleHash` real; `backup/format.go` final;
   `policy/current.go` ResolveDir stub called by main.go; the api server config fields (state dir, release manager,
   blob store, owner keys, Restart).
4. fleetd stubs `policyRoutes` (POST /canvas/policy/publish, 503) from overlord.go and `policyMinion` (OnKind
   policy.bundle) from minion.go.
5. CLI: `trellisd backup init-key|run|verify`, `trellisd restore`, `trellisd ctl stage` (stubs in backup.go,
   restore.go, ctl_stage.go); doctor lists `checkCoexist` (doctor_coexist.go stub).
6. Aux stubs: `mission/src/rules/{model,compile,drafts,api,diff}.ts`, `src/traces/{spans,metrics,otlp,api}.ts`,
   `src/updates/{rollout,api}.ts`, `src/backup/{schedule,api}.ts` (each dir with an index), `fleet/src/minion/update.ts`.
7. aux-node `wire_tail_overlord.ts` (called from missions.ts) and `wire_tail_minion.ts` (called from fleet.ts with the
   intake pause hook), both no-ops; `[backup]`, `[updates]`, `[telemetry]` in config.ts.
8. `schema/v1/aux-api.json` entries for the tail routes (implemented false).
9. Static stubs `rules-tab.mjs`, `updates.mjs`, `backup-card.mjs` imported by `ops.mjs`; `#updates-slot` and
   `#backup-slot` in `tabs-machines.mjs`.
10. Every stub carries the marker comment `STUB(T1NN)` naming its card; T189's accept greps that none is left.

## Test files owned by later cards (T169 must not create them except its own; each card's accept line checks for its own)
`core/internal/policy/{check,versions}_test.go`, `core/internal/api/policy_check_test.go` (T170);
`aux/packages/mission/src/rules/{compile,drafts}.test.ts` (T171); `aux/packages/mission/src/rules/{api,diff}.test.ts` (T172);
`aux/packages/mission/src/traces/{spans,otlp,api}.test.ts`, `docs/traces.md` (T173);
`core/internal/backup/{backup,crypt}_test.go`, `core/internal/api/backup_rpc_test.go`, `core/cmd/trellisd/backup_test.go` (T174);
`core/internal/release/apply_test.go`, `core/internal/api/release_apply_test.go` (T175);
`aux/packages/mission/src/updates/{rollout,api}.test.ts`, `aux/packages/fleet/src/minion/update.test.ts` (T176);
`core/cmd/trellisd/doctor_coexist_test.go`, `scripts/test_coexist.py`, `docs/coexist.md` (T177);
`core/cmd/trellisd/ctl_stage_test.go` (T178); `core/internal/fleetd/policy_{push,apply}_test.go`,
`core/internal/policy/current_test.go` (T179); `core/internal/backup/restore_test.go`, `core/cmd/trellisd/restore_test.go` (T180);
`scripts/test_install_overlord.py`, `docs/windows-overlord.md` (T181); `aux/packages/aux-node/src/wire_tail_overlord.test.ts` (T182);
`aux/packages/aux-node/src/wire_tail_minion.test.ts` (T183); `aux/packages/mission/static/rules-tab.test.mjs`,
`aux/packages/mission/src/rules/rules-tab.static.test.ts` (T184); `aux/packages/mission/src/backup/schedule.test.ts`,
`aux/packages/mission/static/backup-card.test.mjs`, `aux/packages/mission/src/backup/card.static.test.ts` (T185);
`aux/packages/mission/static/updates.test.mjs`, `aux/packages/mission/src/updates/updates.static.test.ts` (T186);
`core/e2e/e2e009/fleet_tail_test.go` (T187); `core/e2e/e2e007/winov_test.go`, `docs/e2e-winov.md` (T188);
`aux/packages/aux-node/src/tail_wiring.test.ts`, `core/cmd/trellisd/tail_wiring_test.go`, `docs/fleet-tail.md` (T189).
T169's own: `schema/v1/fleet/payloads/policy.bundle.json`, `core/internal/api/tail_test.go`, `aux/packages/mission/src/tail.stubs.test.ts`.

## Contracts (final for this sprint)

### Fleet kinds
| Kind | Direction | Origin | Subject | Payload |
|---|---|---|---|---|
| `policy.bundle` | O2M | C (privileged: only the overlord core sends it) | `trellis.v1.m.<id>.cmd.policy.bundle` | `{version, hash, parent, by, obj_ref, sig, at}`: `obj_ref` = the blob sent by `fleet.send_object` just before (the JCS bundle document `{schema, policies, golden}`), `sig` = the artifact signature JSON (kind `policy`, signed with the realm key) |
| `update.offer` | O2M | X (aux) | `trellis.v1.m.<id>.cmd.update.offer` | `{offer_id, version, targets: [{name, kind: "core"\|"aux", os, arch, ref, sig_ref, size, sha256}], drain_s, by, at}` |

### Events (producer in brackets)
- `policy_published` [overlord core] existing `{version, hash, by, parent}` + optional `note`, `rollback_of`, `golden: {passed, total}`, `files: [{name, sha256}]`.
- `policy_applied` [every node's core, the overlord included] existing `{version, hash, by, parent}` + optional `result: "applied"|"refused"`, `error`.
- `update_offered` [overlord aux] `{offer_id, version, node, targets: [{name, kind}], by}`
- `update_result` [minion aux, and the overlord aux for itself] `{offer_id, version, phase: "draining"|"applying"|"done"|"failed", kind?, error?, drained_tasks?}`
- `backup_run` [overlord core] `{backup_id, ok, target, files, bytes, duration_ms, integrity: "ok"|"failed", error?, by}`
- `restore_done` [core, appended to the restored ledger by `trellisd restore`] `{backup_id, epoch_from, epoch_to, by}`

### Core methods (permission; shapes)
- `policy.check {schema?, policies, golden?: GoldenCase[]}` -> `{ok, errors: [{file, line?, msg}], golden: {passed, total, flipped: [{name, expected, got}]}}` [aux, admin]. Runs the request's golden cases plus the packaged `policy/golden` set.
- `policy.versions {version?}` -> `{current: {version, hash}, versions: [{version, hash, by, at, parent, note?, rollback_of?}], files?: {schema, policies, golden}}` (files when `version` is given) [aux, admin].
- `release.apply {targets: [{name, kind, ref, sig_ref}]}` -> `{ok, staged: [{name, kind, version}], restart: boolean}` [aux]. The core verifies the owner release key for every target; restart true = the core exits cleanly after the reply and trellis-boot swaps `trellisd.next`.
- `backup.run {target?, keep?}` -> `{backup_id, ok, dir, files, bytes, integrity, error?}` [aux, admin].
- `backup.status {}` -> `{last: <backup_run payload> | null, target, key_fp | null}` [aux, admin].

### Version store (core, T170)
`<state>/policy/versions/<n>/` = `schema.cedarschema`, `policies.cedar`, `golden/*.json`, `meta.json {version, hash, parent, by, at, note?, rollback_of?}`, `bundle.sig.json` (when signed); `<state>/policy/current` names the active version. The packaged bundle is version 0 (hash = `policy.BundleHash`, the formula serve uses today). Versions only go up.

### Backup format (core, T174 writes, T180 reads)
```
<target>/trellis-backup-<UTC yyyymmddThhmmssZ>/
  manifest.json   {v: 1, backup_id, created_at, node_id, realm_id, epoch, core_version,
                    files: [{path, sha256, size}],
                    realm_key: {alg: "x25519-hkdf-sha256-aes256gcm", key_fp, file: "core/realm.key.enc"}}
  core/ledger.db, core/registry.db            (sqlite VACUUM INTO)
  core/realm/...                              (realm id and epoch files; never the plain key)
  core/realm.key.enc                          (the realm key sealed to <state>/backup/owner.pub)
  core/blobs/...                              (the blob store)
  policy/versions/..., policy/current
  aux/config/...                              (aux toml files and the agents' skills dirs)
```
Owner key: `trellisd backup init-key --out <file>` writes the X25519 private key (PEM, 0600) to `<file>` and the public key to `<state>/backup/owner.pub`. Target: `backup.run` target, else `[backup] target`, else `<state parent>/backup` (owner 25 Nov); keep the newest 7.

### Rule rows (aux, T171)
```
RuleRow = {id, effect: "permit" | "forbid", who: {any_agent: true} | {agent: string} | {plugin: string},
           kind: "path" | "binary" | "endpoint" | "package" | "operation" | "scope",
           path?: {actions: ("fs.read"|"fs.write"|"fs.delete")[], prefix},
           binary?: {argv_prefix},
           endpoint?: {host, port?},                    // host exact or *.host
           package?: {manager_verb, name},               // e.g. "pip install", "requests"
           operation?: {actions: string[], class?},      // any schema action; app.act with a class
           risk_max?: number, note?}
Draft = {rows: RuleRow[], raw: string, note?, updated_by, updated_at}
```
`compile({rows, raw}) -> {cedar, errors}`, `parse(cedar) -> {rows, raw}`, `describe(row) -> string`, `createDrafts({dir, now})`.

### Aux signatures (stubs in T169, bodies by the named card)
- mission rules: `describe`, `compile`, `parse`, `createDrafts` (T171); `handleRules(deps, req, res)`, `diffLines(a, b)` (T172).
- mission traces: `createSpans({versionsOf, keepH, now})`, `metrics()`, `toOtlpJson(spans)`, `createPusher({endpoint, post, every_s})`, `handleTraces(deps, req, res)` (T173).
- mission updates: `createRollout({call, append, releasesDir, now})`, `handleUpdates(deps, req, res)` (T176).
- mission backup: `createBackupSchedule({call, schedule, now, setTimer})`, `handleBackup(deps, req, res)` (T185).
- fleet: `createUpdater({call, append, intake, drainS, stateFile, now})` with `onOffer`, `resume` (T176).
- aux-node: `wireTailOverlord({port, append, router, ledger, fleetStatus, config, onError}): Disposer` (T182), `wireTailMinion({port, intake, config, onError}): Disposer` (T183).

### Node config
Aux (`aux.toml`, optional):
```
[backup]
target = ""                 # owner question 1; empty = <state parent>/backup (owner 25 Nov: trellis/backup on the main machine)
schedule = "daily 03:00"
keep = 7
[updates]
dir = ""                    # empty = <root>/releases (scripts/release.sh output dirs)
drain_s = 600
[telemetry]
otlp_endpoint = ""          # empty = no push; GET /mission/api/traces/otlp always works
keep_h = 24
```
Core: `coexist.json` next to core.toml (`/etc/trellis/coexist.json`, `C:\ProgramData\Trellis\coexist.json`):
`{"neighbours": [{"name", "health_url"?, "unit"?, "user_unit"?, "port"?}]}`. No file = no neighbours.

## HTTP shapes (final for this sprint)
Aux, through the `/mission/` proxy (owner-only by the core, as in sprints 11 to 13):
- `GET /mission/api/rules` -> `{current: {version, hash, by, at}, draft: Draft | null, versions: [...], nodes: [{node, version, hash, result, at, on_latest}]}`
- `PUT /mission/api/rules/draft {rows, raw, note?}` -> `{ok, cedar, errors}`
- `POST /mission/api/rules/check {}` (the saved draft) -> the `policy.check` answer, or `{ok: false, errors}` from the compiler
- `GET /mission/api/rules/versions/<v>` -> `{version, files: {schema, policies, golden}}`
- `GET /mission/api/rules/diff?from=<v>&to=<v>` -> `{from, to, lines: [{op: "+"|"-"|" ", text}]}`
- `GET /mission/api/traces?node=&since=&until=&limit=` -> `{spans: [{trace_id, span_id, parent_span_id?, name, start, end, attributes}], dropped}`
- `GET /mission/api/traces/otlp?node=&since=` -> an OTLP/JSON `ExportTraceServiceRequest`
- `GET /mission/api/metrics` -> `{nodes: [{node, core_version, aux_version, turns, model_calls, input_tokens, output_tokens, tool_calls, tool_errors, compactions, p50_tool_ms, lag_events, dropped}]}`
- `GET /mission/api/updates` -> `{releases: [{version, targets: [{name, kind, os, arch}]}], target: version | null, nodes: [{node, os, arch, core_version, aux_version, on_target, phase?, error?}]}`
- `POST /mission/api/updates/rollout {version, nodes?}` -> `{ok, offer_ids}` (one click)
- `GET /mission/api/backup` -> `backup.status` + `{next_run}`; `POST /mission/api/backup/run` -> the `backup.run` answer
Core front door (overlord, owner login by WhoIs, like `/canvas/approvals/<id>`):
- `POST /canvas/policy/publish {policies, schema?, golden?, note?, rollback_of?}` -> `{ok: true, version, hash, golden, sent_to: [node]}`; 409 `{ok: false, golden: {flipped}}`; 400 `{ok: false, errors}`.
Unchanged and read: `/mission/api/stream` (SSE; the new events appear there), `fleet.status`, `/ops/stop`.

## Wave 14.0 (contracts, first)
- [ ] T169 [claude] 0 pts, ~60 core lines: contracts, stubs, wiring points (item list above)

## Wave 14.1 (parallel, disjoint files)
- [ ] T170 [claude] 2 pts: policy check, golden runner, version store (E10-S03 2)
- [ ] T171 [agy] 3 pts: rules model, compiler to Cedar, drafts (E10-S02 3)
- [ ] T172 [agy] 2 pts: rules API, per-node applied version, diff (E10-S02 1, E10-S04 1)
- [ ] T173 [agy] 4 pts: traces and metrics from the replicated ledger, gap fill, OTLP export (E18-S01 3, E18-S07 1)
- [ ] T174 [claude] 3 pts: overlord backup, owner key, integrity check (E23-S01 3)
- [ ] T175 [claude] 1 pt: release.apply, owner-signed aux and core artifacts (E25-S01 1)
- [ ] T176 [claude] 1 pt: update rollout node by node and the minion drain (E25-S01 1)
- [ ] T177 [claude] 2 pts: coexist doctor check, identifier audit, guide (E34-S01 2)
- [ ] T178 [claude] 3 pts: signed aux bundle in the release, `ctl stage`, both install lines stage it (AUX-PKG 3)

## Wave 14.2 (core wiring, restore, Windows overlord, the pages)
- [ ] T179 [claude] 2 pts: policy publish route, sign, push; minion verify, swap, ack (E10-S03 2)
- [ ] T180 [claude] 2 pts: restore with epoch bump (E23-S02 2)
- [ ] T181 [claude] 2 pts: install.ps1 -Overlord, setup on Windows, guide (E24-S08 2)
- [ ] T182 [claude] 1 pt: overlord wiring of rules, traces, backup, rollout (E18-S01 1)
- [ ] T183 [claude] 1 pt: minion wiring of update.offer to the updater (E25-S01 1)
- [ ] T184 [agy] 4 pts: Rules tab (E10-S02 3, E10-S04 1) - S06
- [ ] T185 [agy] 1 pt: backup schedule and backup card (E23-S01 1) - S40
- [ ] T186 [agy] 1 pt: version drift and rollout view (E25-S03 1) - S40

## Wave 14.3 (live proof and finish)
- [ ] T187 [claude] 3 pts: e2e009 F1 rules, F2 rollback, F3 traces, F4 backup and restore, F5 rollout, F6 coexistence on the live rig; runners with `--dry` (E2E-TAIL 3)
- [ ] T188 [claude] 2 pts: Windows overlord lane (e2e006, e2e007 with the overlord on the Windows host, backup and restore there); runner with `--dry` (E24-S08 2)
- [ ] T189 [claude] 0 pts: no stub left (grep), end-to-end wiring tests from main.ts and trellisd main.go, implemented flags, owner guide

## Orchestrator (0 points; details in `plan.md`)
- [ ] O14a before wave 0: sprint 13 closed, e2e009 S1-S6 and M1-M4 green, core size re-measured, owner questions answered; Node runtime archives cached and pinned after T178
- [ ] O14b after wave 1: e2e009 still green; one release with the aux bundle installed into a fresh container
- [ ] O14c after wave 2: screenshots (S06, S40)
- [ ] O14d after wave 2: one manual rules publish on the demo pair, kept across a TrellisBoot restart
- [ ] O14e after wave 3: e2e009 Linux lane with the fleet-tail subtests
- [ ] O14f after wave 3: Windows overlord lane on ryzen; e2e009 Windows lane items (spec 013 "The Windows lane must also show")
- [ ] O14g after wave 3: coexist.json on the master box and ryzen from the app registry, doctor green; the owner's exit test (spec 013 scenario 9)

## Accept dry-run (25 Nov, main 1b056bd)
`check()` parses all 21 cards with fctl's own `run_card.parse_card_fields` / `resolve_repo` (`--dry`: repo ok, owns count, accept ends
`accept-ok`), asserts no accept line names pwsh, powershell, signtool, sc.exe, ssh, scp, lxc, sudo or a `.ps1`, every runner appears only
with `--dry`, owns are disjoint within each wave, wave 0 owns every stub file a later card fills, every card names its wiring on the real
entry point and its entry test (owned or a later card's), every card owns a test file, only T169, T182 and T183 own entry-point files and no
agy card owns one, no phone or narrow-screen text, no known app name, demo address or neighbour service, and the core projection stays
under the ceiling. Each full accept line fails at its own `test -f` until the card has written its tests. With the `test -f` prefixes
removed, the tooling and aux parts pass on a clean main: `python3 scripts/api_compat.py` (OK, 68 methods), `scripts/test_release.py`,
`test_install.py`, `test_install_service.py` (OK), `bash scripts/e2e009.sh --dry` (ok), `gofmt -l e2e` and `go vet` of `./e2e/e2e006/`,
`./e2e/e2e007/`, `./e2e/e2e009/` with the e2e and privileged tags on Linux and GOOS=windows (0), `pnpm install --frozen-lockfile` and
`pnpm --filter` test for mission, fleet and aux-node (all exit 0), and T189's stub grep (0: no marker on main). `scripts/e2e-winov.sh` does not
exist yet (T188 writes it; its accept fails at `test -f` first). The core `GOACC` parts are the chain `scripts/ci.sh` and the sprint-13 cards
ran; not re-run here (no core code changes in this kit).

## Totals (from `s14_tail_cards.py --totals`)

| Card | Wave | Builder | Points | Stories | Core lines (est / cap) | Mockup |
|---|---|---|---|---|---|---|
| T169 | 14.0 | t3-claude | 0 | contracts | 60 / 80 | - |
| T170 | 14.1 | t3-claude | 2 | E10-S03 2 | 120 / 150 | - |
| T171 | 14.1 | t3-agy | 3 | E10-S02 3 | 0 / 0 | - |
| T172 | 14.1 | t3-agy | 2 | E10-S02 1, E10-S04 1 | 0 / 0 | - |
| T173 | 14.1 | t3-agy | 4 | E18-S01 3, E18-S07 1 | 0 / 0 | - |
| T174 | 14.1 | t3-claude | 3 | E23-S01 3 | 200 / 250 | - |
| T175 | 14.1 | t3-claude | 1 | E25-S01 1 | 100 / 120 | - |
| T176 | 14.1 | t3-claude | 1 | E25-S01 1 | 0 / 0 | - |
| T177 | 14.1 | t3-claude | 2 | E34-S01 2 | 60 / 80 | - |
| T178 | 14.1 | t3-claude | 3 | AUX-PKG 3 | 40 / 50 | - |
| T179 | 14.2 | t3-claude | 2 | E10-S03 2 | 200 / 250 | - |
| T180 | 14.2 | t3-claude | 2 | E23-S02 2 | 140 / 180 | - |
| T181 | 14.2 | t3-claude | 2 | E24-S08 2 | 20 / 20 | - |
| T182 | 14.2 | t3-claude | 1 | E18-S01 1 | 0 / 0 | - |
| T183 | 14.2 | t3-claude | 1 | E25-S01 1 | 0 / 0 | - |
| T184 | 14.2 | t3-agy | 4 | E10-S02 3, E10-S04 1 | 0 / 0 | S06-guardrails-editor.html |
| T185 | 14.2 | t3-agy | 1 | E23-S01 1 | 0 / 0 | S40-machines.html |
| T186 | 14.2 | t3-agy | 1 | E25-S03 1 | 0 / 0 | S40-machines.html |
| T187 | 14.3 | t3-claude | 3 | E2E-TAIL 3 | 0 / 0 | - |
| T188 | 14.3 | t3-claude | 2 | E24-S08 2 | 0 / 0 | - |
| T189 | 14.3 | t3-claude | 0 | finish | 0 / 0 | - |
| **Total** | | | **40** | | **940 / 1180** | |

| Story | PRD points | Plan points | Points left (cards) |
|---|---|---|---|
| E10-S02 | 8 | 7 | 7 |
| E10-S03 | 5 | 4 | 4 |
| E10-S04 | 3 | 2 | 2 |
| E18-S01 | 5 | 4 | 4 |
| E18-S07 | 2 | 1 | 1 |
| E24-S08 | 5 | 4 | 4 |
| E23-S01 | 5 | 4 | 4 |
| E23-S02 | 3 | 2 | 2 |
| E25-S01 | 5 | 3 | 3 |
| E25-S03 | 2 | 1 | 1 |
| E34-S01 | 3 | 2 | 2 |
| AUX-PKG | 0 | 3 | 3 |
| E2E-TAIL | 0 | 3 | 3 |
| **Total** | **46** | **40** | **40** |

- wave 14.0: 1 cards (T169), 0 points, 60 core lines
- wave 14.1: 9 cards (T170, T171, T172, T173, T174, T175, T176, T177, T178), 21 points, 520 core lines
- wave 14.2: 8 cards (T179, T180, T181, T182, T183, T184, T185, T186), 14 points, 360 core lines
- wave 14.3: 3 cards (T187, T188, T189), 5 points, 0 core lines
- builders: 6 of 21 cards on t3-agy (T171, T172, T173, T184, T185, T186), share 0.29
- points: 40 (PRD 46 points; built credit 12: E10-S02 -1, E10-S03 -1, E10-S04 -1, E18-S01 -1, E18-S07 -1, E24-S08 -1, E23-S01 -1, E23-S02 -1, E25-S01 -2, E25-S03 -1, E34-S01 -1; new AUX-PKG +3 found while mapping, E2E-TAIL +3 for the live e2e009 scenarios)
- core: estimate 940 (caps 1180), at x2.0 1880; now 42305, projected 44185 of ceiling 45000
- deferred: none
