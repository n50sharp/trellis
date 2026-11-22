# Tasks 007, sprint 7 (each task = one factory card; builder t3-claude for every card, owner decision 2026-11-22)

Points are the PRD points left per story (`current-state.md`). Core lines are first-party non-test Go lines in
trellisd (estimate / hard cap). Totals come from `scripts/s7_cards_draft.py --totals`; do not edit them by hand.

## Wave 0 (orchestrator, on main before any card)
- [x] O7a Fleet kinds and payload schemas in `schema/v1/fleet` (and the byte-identical embedded copy in
  `core/internal/fleet/schema`): `scope.set` (O2M C), `cred.renew` and `cred.renew.reply`, `key.rotate` and
  `key.rotate.reply` (M2O C request-reply), `sys.revoke` (O2all C), `node.pause` and `node.kill` (O2M C),
  `obj.chunk` and `obj.done` (O2M on `m.<id>.cmd.obj.*`) and `obj.up.chunk` and `obj.up.done` (M2O on
  `m.<id>.evt.obj.*`, so they ride the durable EVT stream), all origin C, triggered by `fleet.send_object`, sharing
  the payload schemas `obj.chunk.json` and `obj.done.json`; `obj.ready` (local delivery only). Add a `scope` field to every kind (`view|pause_kill|work|none`) and set it on the 5 sprint-6 kinds. Add the
  join wire schema `schema/v1/fleet/join.json` (request, signature header, response with outcome, reason, node_id,
  scopes, credential).
- [x] O7b Event kind `key_rotated` (`core/internal/events/events.go`, `schema/v1/events.json`, regenerate aux types)
  and guard_notice kind `unavailable` (events.json and aux-api.json enums).
- [x] O7c Core API entries in `schema/v1/core-api.json` with `implemented: false`: `node.list`, `node.approve`,
  `node.revoke`, `node.scope_set` (admin, overlord only), `fleet.send_object` (aux, admin), `blob.get` params
  `offset` and `length`, `policy.decide` result field `hardline`, and `fleet.status` fields `lease_expires`,
  `orphan`, `degraded[]`, `nodes[].scopes`, `nodes[].state_reason`, `nodes[].duplicate_of`. Permission rows in
  `core/internal/api/api.go`. `scripts/api_compat.py` passes.
- [x] O7d Cedar join contract: `policy/schema.cedarschema` gets entity `Node` and action `node.join`, plus optional
  Resource attributes `tag`, `invite`, `duplicate_host` and `argv`. `policy/default.cedar` gets
  `permit-node-join-invited` and `forbid-node-join-used-invite`. Add 4 golden cases
  (`policy/golden/52_join_invited_permit.json` ... `55_join_no_invite_ask.json`). TestGoldenCases stays green.
- [x] O7e fleetd extension points (contract only, about 40 lines): `fleetd.Config` fields `Policy`, `Recorder`,
  `PolicySource`, `GetDir`, `CredTTLS`, `RequireCred` (default false), `KeyRotateDays`, `LeaseS`, `Blobs`, `Stop`,
  `MaxObjectBytes`. Runtime fields `ovx overlordExt`, `mnx minionExt`, `ext extState`, with empty types declared in
  `join_server.go`, `join_client.go` and `hooks.go`. Empty hooks `startExtras(ctx, role)`, called at the end of both
  start paths, and `fillStatus(*Status)`, called from `Status`.
- [x] O7f Owner: answers to plan decisions A to K (2026-11-22: yes to all defaults put to him; rest at defaults). Creates the non-ephemeral reusable
  pending auth key (B) and the development release key (E). Neither goes into a card.
- [x] O7g spec, plan, tasks and current-state 007 committed; `s7_cards_draft.py` reviewed and renamed to
  `s7w<N>_cards.py` per wave.

## Wave 1 (parallel, disjoint files; no fleetd, trellisd or API edits)
- [x] T074 [claude] 5 pts, ~230 core lines: core registry v2 (states pending/active/quarantined/revoked, scopes,
  invites, join nonces, key history, migration) and `core/internal/join` (signature, freshness, WhoIs identity,
  duplicate host, Cedar join decision: permit approve, forbid deny, ask quarantine) (E12-S01 3, E12-S02 1, E12-S04 1)
- [x] T075 [claude] 2 pts, ~150: `core/internal/cred`: realm-signed 1 h channel credential, rotation proof (new key
  signed, carried under the old key), atomic key swap, root-only storage (E12-S03 2)
- [x] T076 [claude] 4 pts, ~70: core policy: embedded hard-line set evaluated before the bundle (`E_HARDLINE`),
  built-in no-bundle set, `node:` principal, p99 test, hard-line and no-bundle golden cases (E10-S01 1, E10-S05 1,
  E26-S02 2)
- [x] T077 [claude] 2 pts, ~130: `core/internal/fleetobj`: 128 KiB chunks, assembler with whole-object SHA-256
  check, 64 MiB cap (E12-S07 2)
- [x] T078 [claude] 5 pts, 0 core: aux: policy check on every tool call, 3-denial circuit breaker, guard kind
  `unavailable` for the old misuse, untrusted shell/process/fleet text, `trellis status` degraded banner (E10-S01 2,
  E10-S05 1, E10-S06 1, E26-S03 1)
- [x] T079 [claude] 4 pts, 0 core: `scripts/release.sh` (build once per target, version baked, SHA256SUMS, 7.1
  signatures), `aux/scripts/sign-artifact.mts` with a Go interop test, `.deb` build with the boot unit, no-git
  startup version test (E24-S06 2, E24-S02 2)
- [x] T080 [claude] 3 pts, 0 core: `packaging/get/install.sh` and `install.ps1` (one argument, checksums first,
  pin, config, service or boot task, wait for the join, `--uninstall`/`--purge`, `--from`), the exact pasted-line
  format, no-root tests (E24-S01 3)

## Wave 2 (parallel; fleetd split by file through the wave-0 extension points)
- [x] T081 [claude] 7 pts, ~260: fleetd overlord: `POST /v1/join`, `/get/` on :4443, credential admission in natsx
  (behind `RequireCred`), `cred.renew` and `key.rotate` handlers, revoke with client disconnect, 15 s sweep and
  signed `sys.revoke`, scope enforcement and `scope.set`, approve (E12-S01 2, E12-S02 1, E12-S03 1, E12-S04 2,
  E24-S01 1)
- [x] T082 [claude] 5 pts, ~170: fleetd minion: join client (invite, idempotent re-join for a credential), auth key
  file removed after login, credential as NATS token and renewal, key rotation with rollback, `sys.revoke` stop,
  scope store, `node.pause`/`node.kill` to the local stop (E12-S01 2, E12-S02 1, E12-S03 1, E12-S04 1)
- [x] T083 [claude] 4 pts, ~150: fleetd lease of `lease_s`, orphan watchdog with `degraded`/`recovered`,
  `fleet.status` fields, `DegradedErr` for the broker, object send and receive over the link with `obj.ready`
  (E26-S01 3, E12-S07 1)

## Wave 3
- [ ] T084 [claude] 3 pts, ~215: trellisd `node invite|approve|revoke|scope|list|rotate-key`, core API methods of
  O7c implemented, `[fleet]` keys, no-bundle start instead of exit, broker orphan gate, `ctl status` degraded
  banner, one FakeNet integration test of the whole join-to-revoke path (E24-S01 1, E26-S01 1, E26-S02 1)
- [ ] T085 [claude] 1 pt, 0 core: `e2e007` privileged suite, scenarios 1 to 14 (overlord Linux in LXD, LXD minions
  on Ubuntu LTS and Debian stable, Windows ryzen as LocalSystem), scripts with `--dry`, `docs/e2e007.md`; the
  orchestrator runs it (E24-S02 1)

## Totals (from `s7_cards_draft.py --totals`)
| Card | Wave | Points | Stories | Core lines (est / cap) |
|---|---|---|---|---|
| T074 | 1 | 5 | E12-S01 3, E12-S02 1, E12-S04 1 | 230 / 290 |
| T075 | 1 | 2 | E12-S03 2 | 150 / 190 |
| T076 | 1 | 4 | E10-S01 1, E10-S05 1, E26-S02 2 | 70 / 90 |
| T077 | 1 | 2 | E12-S07 2 | 130 / 160 |
| T078 | 1 | 5 | E10-S01 2, E10-S05 1, E10-S06 1, E26-S03 1 | 0 / 0 |
| T079 | 1 | 4 | E24-S06 2, E24-S02 2 | 0 / 0 |
| T080 | 1 | 3 | E24-S01 3 | 0 / 0 |
| T081 | 2 | 7 | E12-S01 2, E12-S02 1, E12-S03 1, E12-S04 2, E24-S01 1 | 260 / 320 |
| T082 | 2 | 5 | E12-S01 2, E12-S02 1, E12-S03 1, E12-S04 1 | 170 / 210 |
| T083 | 2 | 4 | E26-S01 3, E12-S07 1 | 150 / 190 |
| T084 | 3 | 3 | E24-S01 1, E26-S01 1, E26-S02 1 | 215 / 270 |
| T085 | 3 | 1 | E24-S02 1 | 0 / 0 |
| wave 0 (orchestrator) | 0 | 0 | contracts | 40 / 40 |
| **Total** | | **45** | | **1415 / 1760** |

| Story | PRD | Left |
|---|---|---|
| E12-S01 | 8 | 7 |
| E12-S02 | 3 | 3 |
| E12-S03 | 5 | 4 |
| E12-S04 | 5 | 4 |
| E12-S07 | 3 | 3 |
| E24-S01 | 5 | 5 |
| E24-S02 | 3 | 3 |
| E24-S06 | 3 | 2 |
| E26-S01 | 5 | 4 |
| E26-S02 | 3 | 3 |
| E26-S03 | 2 | 1 |
| E10-S01 | 8 | 3 |
| E10-S05 | 3 | 2 |
| E10-S06 | 3 | 1 |
| **Total** | **59** | **45** |

- wave 1: 7 cards (T074, T075, T076, T077, T078, T079, T080), 25 points, 580 core lines
- wave 2: 3 cards (T081, T082, T083), 16 points, 580 core lines
- wave 3: 2 cards (T084, T085), 4 points, 215 core lines
- core: estimate 1415 (caps 1760), at the sprint-6 overrun x1.8 2547; headroom 2015 (plan decision F)

## Carried
- Sprint-4, -5 and -6 suites stay green (`scripts/ci.sh`, `scripts/e2e004*`, `scripts/e2e005*`, `scripts/e2e006*`).
- After wave 2, the orchestrator runs `bash scripts/core_size.sh`. Above 35,000 it applies plan decision F (the
  conditional raise or the cut list) before wave 3.
- [ ] flake: core/internal/boot TestRestartHealthyCrashWithBackoff fails under load (readiness timeout, failed_starts=1); 5/5 pass unloaded; seen 2026-11-22 at load ~15
