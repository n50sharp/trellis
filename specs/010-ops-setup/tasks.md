# Tasks 010, sprint 11: set up and see it (each task = one factory card; builder per card: t3-claude, except the low-risk UI cards T131 and T132 on t3-agy, share 0.14; owner standing order "mostly claude, some agy"). Desktop only: the phone view moved to a later sprint (owner 24 Nov: "Push the phone build later. Focus on computer.")

Points count only what the code does not do yet (`plan.md` "Recounts"). Core lines are first-party non-test Go
lines in trellisd (estimate / hard cap = estimate plus 25 percent). Totals come from
`../../scripts/s11_ops_cards.py --totals`; do not edit them by hand. Card bodies: `s11_ops_cards.py --show <id>`.
The script is a dry-run draft (`--dry`); `--create --wave <w> --topic <t>` exists but no card is created by this
plan. Card ids start at T121 (T117-T120 are reserved for the sprint-12 stories in `specs/009-missions/tasks.md`).
UI cards follow the mockups in `/home/ngom/fleet-workspaces/trellis-harness/docs/ux/` (S40-machines, S41-approvals,
S42-stop, S43-first-run) when present, else the S30 look. Any website may be opened (no approved-site
list).

## Wave 0 item list (card T121, first and alone; the orchestrator verifies and merges it before wave 1)
1. Fleet kind `node.resume` (O2M, origin C, scope `pause_kill`, subject `trellis.v1.m.<id>.cmd.node.resume`,
   payload `{reason, agent_id?}`) in `schema/v1/fleet/kinds.json` + `payloads/node.resume.json`, the embedded copy
   under `core/internal/fleet/schema/`, the envelope kind table.
2. Optional `expires_at` (RFC 3339) on `approval_requested`: `schema/v1/events.json`, `events.go` PayloadFields,
   `audit.Approval`; the broker fills it.
3. `api.Server.FleetStop` hook; `stop.set` / `stop.clear` scope `fleet` call it (E_UNAVAILABLE while nil);
   `fleetd.(*Runtime).StopFleet` stub; wired on the overlord in `main.go`.
4. Front-door stubs `frontdoor_stop.go` (`stopRoutes`) and `frontdoor_setup.go` (`setupRoutes`) called in
   `overlord.go`; `Canvas` gains `ConfigPath`, `GetDir`; `pane.go` mounts the canvas state on every overlord.
5. `trellisd setup` stub (`setup.go`, exit 2) and its `main.go` case.
6. Aux `src/ops/index.ts` `createOps({fleetStatus, kanban, chat, now?})` with 501 stubs `machines.ts`,
   `approvals.ts`, exported from `@trellis/mission`, chained first in the aux-node overlord `http()`.
7. `schema/v1/aux-api.json` entries `GET /mission/api/machines`, `GET /mission/api/approvals` (implemented false).
8. Static mount points: `static/ops.mjs` importing stub modules `stop.mjs`, `tabs-machines.mjs`,
   `tabs-approvals.mjs`, `counts.mjs`; `index.html` loads `ops.mjs` and has `#stop-slot`; `/canvas/` `index.html`
   gets `#stop-slot` and the `stop.mjs` script.

## Test files owned by later cards (T121 must not create them; each card's accept line checks for its own)
`core/internal/fleetd/stop_fleet_test.go`, `frontdoor_stop_test.go` (T122); `core/internal/fleetd/frontdoor_setup_test.go`,
`core/cmd/trellisd/setup_test.go` (T123); `static/setup.test.mjs`, `src/ops/setup.static.test.ts` (T124);
`src/ops/machines.test.ts`, `static/machines.test.mjs` (T125); `src/ops/approvals.test.ts`, `static/approvals.test.mjs`
(T126); `static/stop.test.mjs`, `src/ops/stop.static.test.ts` (T127); `core/cmd/trellisd/doctor_checks_test.go`
(T128); `scripts/test_uninstall.py` (T129); `core/internal/pane/wrap_windows_test.go`,
`core/internal/supervisor/handles_test.go` (T130); `src/ops/tabs.static.test.ts` (T131); `static/counts.test.mjs`,
`src/ops/counts.static.test.ts` (T132); `docs/setup.md` (T134). Paths under `static/` and `src/` are in `aux/packages/mission/`.

## HTTP shapes (final for this sprint)
Core, on the overlord front door `:4443`, owner-only through `missionOwner` (untagged device of the owner login,
same origin), actor `human:<login>`; errors as `canvasErr` (`{ok: false, error, message}`):
- `GET /setup/claim?t=<token>` — NOT owner-gated (no owner yet): an untagged tailnet device; a valid unused token
  writes `[fleet] owner_login` and the live owner, consumes the token, `302 /mission/static/setup.html`; else 403.
- `GET /ops/setup` → `{owner_login, authkey_present, get_dir_ok, overlord_host}`.
- `POST /ops/setup/authkey {authkey}` → `{ok: true}` (writes the pending authkey file 0600 when absent; 409 when
  present).
- `POST /ops/setup/install-line {os: "linux"|"windows"}` → `{os, line, expires_at}`.
- `POST /ops/setup/approve/{node_id}` → `{ok: true, node_id, state}`.
- `GET /ops/stop` → `{stopped, by?, at?, kill_inflight, local, nodes: [{node_id, host, sent, error?}]}`.
- `POST /ops/stop {kill_inflight?: true}` → same shape after the stop; `DELETE /ops/stop` → same shape after resume.

Aux, through the `/mission/` proxy (owner-only by the core):
- `GET /mission/api/machines` → `{machines: [{node_id, host, os, role: "overlord"|"minion", state:
  "active"|"quarantined"|"pending"|"revoked", online, last_seen?, heartbeat_age_ms?, outbox_depth?, degraded:
  [{what, detail}], current?: {mission_id, task_id, progress, pane_id?}}]}` (overlord first, then by host).
- `GET /mission/api/approvals?state=pending|all` → `{approvals: [{request_id, msg_id, mission_id, task_id?, minion,
  what, risk, reason, requested_at, expires_at, state: "pending"|"approved"|"denied"|"expired", decided_by?}]}`
  (newest first). Decide = the existing `POST /mission/api/<mission_id>/chat/<msg_id>/<approve|deny> {note?}`.
- Unchanged and read by T132: `GET /mission/api/<id>/kanban`, SSE `/mission/api/stream`.

## Wave 11.0 (contracts, first)
- [ ] T121 [claude] 0 pts, ~70 core lines: contracts, stubs, mount points (item list above)

## Wave 11.1 (parallel, disjoint files)
- [ ] T122 [claude] 3 pts, ~150 core lines: fleet stop fan-out (`node.kill`/`node.pause`/`node.resume` to every
  active node), `/ops/stop` (E27-FLEET 3)
- [ ] T123 [claude] 3 pts, ~230 core lines: `trellisd setup` claim link, owner written on claim, `/ops/setup/*`,
  `fleetd.BuildInstallLine` shared with `node invite` (E17-S02 3)
- [ ] T124 [claude] 2 pts: first-run page (owner, auth key, install line per OS with Copy, live join list with
  Approve) (E17-S02 2) — S43
- [ ] T125 [claude] 5 pts: `GET /mission/api/machines` and the Machines tab (E18-S04 5) — S40
- [ ] T126 [claude] 3 pts: `GET /mission/api/approvals` and the approval card (countdown, two taps, expired shown
  as expired), page and overlord panel (E17-S04 2, E29-S02 1) — S41
- [ ] T127 [claude] 3 pts: Stop button on `/mission/` and `/canvas/`, confirm, stopped banner, Resume (E27-UI 3) — S42
- [ ] T128 [claude] 3 pts, ~150 core lines: doctor checks disk, loopback (10013 → antivirus/reserved ports fix),
  clock (E24-S05 3)
- [ ] T129 [claude] 1 pt: uninstall removes agent OS users and homes, `--check` / `-Check`; `install.ps1` installs
  the pinned win64 browser from the get dir and turns panes on (E24-S07 1)
- [ ] T130 [claude] 2 pts, ~200 core lines: Windows pane launch (`wrap_windows.go`, io-pipes argv, explicit
  inherited handle list) (E16-S01w 2)

## Wave 11.2 (over the wave-1 pages)
- [ ] T131 [agy] 2 pts: operations tabs only (page five, panels without placeholders); `sidepanel.test.mjs`
  finally runs (E36-S08a 2) — S30
- [ ] T132 [agy] 2 pts: calm cards, one count source `counts.mjs` (E17-S05o 2) — S30
- ~~old T132 phone view (E17-S07o 3, S44)~~: moved to a later sprint (owner 24 Nov, desktop only)

## Wave 11.3 (Windows lane and finish)
- [ ] T133 [claude] 3 pts: e2e008 and e2e009 Windows lane on ryzen, runners with `--dry` (W-LANE 3)
- [ ] T134 [claude] 0 pts: implemented flags for the ops API entries, `docs/setup.md` owner guide

## Orchestrator (0 points; details in `plan.md`)
- [ ] O11a before wave 0: e2e008 green, O10b, O10c, God's Eye View reachable from ryzen
- [ ] O11b before wave 1: record `chromium_win64` in `packaging/platform-pack.json`, zip in the release cache
- [ ] O11c after wave 1: `scripts/priv-win-sys.sh` on ryzen (T130), install/uninstall round and doctor on ryzen
- [ ] O11d after wave 2: desktop screenshots of every operations page, vision check against S40-S43
- [ ] O11e after wave 3: e2e008/e2e009 Windows lane on ryzen; the owner's exit test (spec 010 scenario 9)

## Accept dry-run (24 Nov, clean `git archive` of main 1a4f61b)
Every card's full accept line fails at its own `test -f` (the missing tests) and nothing else. With the `test -f`
prefix removed: T121-T128, T130-T132, T134 end `accept-ok` (T121 291 s, core cards 20-146 s, aux cards 1-5 s);
T129 stops only at `test_uninstall.py` (no tests yet; its test_install, test_release and pwsh test-install.ps1
parts pass); T133 passes both e2e vets and stops only at the missing `scripts/e2e008-win.sh`. No "command not found"
from a tool.

## Totals (from `s11_ops_cards.py --totals`)

| Card | Wave | Builder | Points | Stories | Core lines (est / cap) | Mockup |
|---|---|---|---|---|---|---|
| T121 | 11.0 | t3-claude | 0 | contracts | 70 / 90 | - |
| T122 | 11.1 | t3-claude | 3 | E27-FLEET 3 | 150 / 190 | - |
| T123 | 11.1 | t3-claude | 3 | E17-S02 3 | 230 / 290 | - |
| T124 | 11.1 | t3-claude | 2 | E17-S02 2 | 0 / 0 | S43-first-run.html |
| T125 | 11.1 | t3-claude | 5 | E18-S04 5 | 0 / 0 | S40-machines.html |
| T126 | 11.1 | t3-claude | 3 | E17-S04 2, E29-S02 1 | 0 / 0 | S41-approvals.html |
| T127 | 11.1 | t3-claude | 3 | E27-UI 3 | 0 / 0 | S42-stop.html |
| T128 | 11.1 | t3-claude | 3 | E24-S05 3 | 150 / 190 | - |
| T129 | 11.1 | t3-claude | 1 | E24-S07 1 | 0 / 0 | - |
| T130 | 11.1 | t3-claude | 2 | E16-S01w 2 | 200 / 250 | - |
| T131 | 11.2 | t3-agy | 2 | E36-S08a 2 | 0 / 0 | S30-overlord-ops.html |
| T132 | 11.2 | t3-agy | 2 | E17-S05o 2 | 0 / 0 | S30-overlord-ops.html |
| T133 | 11.3 | t3-claude | 3 | W-LANE 3 | 0 / 0 | - |
| T134 | 11.3 | t3-claude | 0 | finish | 0 / 0 | - |
| **Total** | | | **32** | | **800 / 1010** | |

| Story | PRD points | Plan points | Points left (cards) |
|---|---|---|---|
| E17-S02 | 5 | 5 | 5 |
| E16-S01w | 2 | 2 | 2 |
| W-LANE | 0 | 3 | 3 |
| E24-S05 | 5 | 3 | 3 |
| E24-S07 | 2 | 1 | 1 |
| E36-S08a | 5 | 2 | 2 |
| E18-S04 | 5 | 5 | 5 |
| E17-S04 | 3 | 2 | 2 |
| E29-S02 | 3 | 3 | 1 |
| E27-UI | 0 | 3 | 3 |
| E27-FLEET | 0 | 0 | 3 |
| E17-S05o | 2 | 2 | 2 |
| **Total** | **32** | **31** | **32** |

- wave 11.0: 1 cards (T121), 0 points, 70 core lines
- wave 11.1: 9 cards (T122, T123, T124, T125, T126, T127, T128, T129, T130), 25 points, 730 core lines
- wave 11.2: 2 cards (T131, T132), 4 points, 0 core lines
- wave 11.3: 2 cards (T133, T134), 3 points, 0 core lines
- builders: 2 of 14 cards on t3-agy (T131, T132), share 0.14
- points: 32 (approved plan 34: E29-S02 3 -> 1, E27-FLEET +3, phone view E17-S07o -3 moved to a later sprint)
- core: estimate 800 (caps 1010), at x2.0 1600; now 40353, projected 41953 of ceiling 45000
