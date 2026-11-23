# Tasks 008, sprint 8: app control slice (each task = one factory card; builder per card: t3-claude, except T091, T094, T095 on t3-agy; owner 2026-11-23 "spread the load mostly to claude and some to agy")

Points are the PRD slice points per story (`current-state.md`). Core lines are first-party non-test Go lines in
trellisd (estimate / hard cap = estimate plus 25 percent). Totals come from
`../scripts/s8_app_control_cards.py --totals` (harness workspace); do not edit them by hand. Card bodies:
`s8_app_control_cards.py --show <id>`. The script is dry-run only; no card exists yet.

## Wave 0 (orchestrator, on main before any card)
- [x] O8a Spike (gate, about 1 hour, like T060 in sprint 6): in a throwaway LXD container as root, run the pinned
  `chrome-headless-shell` linux64 as an agent user inside the Trellis sandbox (bwrap, seccomp, agent cgroup, network
  fence). Answer and write to `specs/008-app-control-slice/spike-o8a.md`: (1) which fds the pipe uses under bwrap
  (fd 3 is seccomp) and whether `--remote-debugging-io-pipes` works, or the remap needed; (2) does Chromium's own
  sandbox start inside bwrap (nested user namespace), or is `--no-sandbox` needed (decision B); (3) screencast fps and
  CPU at 1280x800, JPEG q70, on the shop test page's animation; (4) RSS per pane; (5) proxy auth challenge answered
  over CDP `Fetch.authRequired` works for CONNECT. Nothing in wave 1 starts before the owner has seen (2) and (3).
- [ ] O8b Contracts in `schema/v1`: fleet kinds `live.frame`, `live.overlay`, `live.withheld` (M2O, origin aux,
  plain NATS, non-durable), `live.watch` (O2M, origin aux), `live.lease` (O2M request-reply, origin core),
  `live.input` (O2M, origin core) with payload schemas from design 10.2 to 10.6; natsx subject permissions for
  `m.<id>.live.>` (minion publishes frame, overlay, withheld; subscribes watch, lease, input); payload schemas in
  `events.json` for `pane_action` (design 3 plus 10.3 fields, `update_of`, `approval_state`), `pane_opened`,
  `pane_closed`, `lease_change` (the kinds exist, `core/internal/events/events.go:47-52`). No new event kind.
- [ ] O8c Core API entries in `schema/v1/core-api.json` (`implemented: false`): `proc.launch` kind `pane` params
  (`owner_agent`, `app_origin`, `viewport {w,h}`, `proxy_port`) and result field `proxy_token`; `pane.cdp` (HTTP
  upgrade, aux); `escalation.consume {escalation_id, digest}` (aux); `escalate` op `app.act` allowed for aux;
  `blob.put` params. Permission rows in `core/internal/api/api.go`; `scripts/api_compat.py` passes.
- [ ] O8d Cedar: action `app.act` (Resource attrs `class`, `origin`, `kind`) in `policy/schema.cedarschema`;
  `policy/default.cedar` `permit-agent-app-act-safe` (class `none`) and no permit for the irreversible classes (so
  `ask`); `net.request` Resource attr `scheme` value `tunnel`; 4 golden cases (`56_app_act_safe_permit.json` ..
  `59_tunnel_metadata_forbid.json`). TestGoldenCases green.
- [ ] O8e Core extension points (about 60 lines): `supervisor.Spec.ExtraFiles []*os.File`; in `proc.validate` a
  branch `KindPane` calling `validatePane`/`launchPane` stubs in `core/internal/proc/pane.go`; in fleetd the hook
  `canvasRoutes(mux)` with an empty `core/internal/fleetd/canvas.go`; config fields `fleet.owner_login` and
  `[pane]` (struct only). Copy the hermes-browser-extension URL-guard test cases to
  `core/internal/egress/testdata/urlguard.json` with the MIT header; add `THIRD_PARTY_NOTICES.md`.
- [ ] O8f Aux skeletons: packages `@trellis/pane` (`src/index.ts` exporting the design 10.9 interfaces
  `FrameSource`, `RawFrame`, `WatchProfile`, `PaneLease`, plus the error-code list) and `@trellis/canvas`
  (`static/`, `src/server/index.ts` empty), both with `test` scripts; lockfile updated; hook `startPanes(ctx)` in
  `aux/packages/aux-node/src/main.ts` calling an empty `panes.ts`.
- [x] O8g Platform pack: fetch the pinned chrome-headless-shell linux64 once on the build box, record version and
  SHA-256 in `specs/008-app-control-slice/spike-o8a.md` and `packaging/platform-pack.json`; never in a card.
- [ ] O8h Owner: answers to plan decisions A to H (defaults are fine to start).
- [ ] O8i spec, plan, tasks and current-state 008 committed; `s8_app_control_cards.py` reviewed and split into
  `s8w<N>_cards.py` per wave with the create step.

## Wave 1 (parallel, disjoint files: 4 core libraries, 2 aux libraries)
- [ ] T086 [claude] 4 pts, ~220 core lines: `proc.launch` kind `pane`: pinned headless Chromium as the agent user,
  fixed argv, profile per app origin, binary hash check, pipe fds per O8a; `pane.cdp` relay stream (E16-S01 4)
- [ ] T087 [claude] 2 pts, ~200: per-pane CONNECT tunnel on the agent's loopback range: token, Cedar per host and
  port, metadata refused in every spelling, no TLS interception, audit per tunnel (E16-S01 2)
- [ ] T088 [claude] 3 pts, ~260: `core/internal/live`: header sign and verify per 10.1, plain-NATS publisher,
  `live.publish`, `live.subscribe`, `live.reply`, request-reply helper (E16-S15 3)
- [ ] T089 [claude] 3 pts, ~150: broker op `app.act` (approval-only), `escalation.consume` single use bound to the
  digest; `blob.put` handler (E16-S05 2, E16-S04 1)
- [ ] T090 [claude] 7 pts, 0 core: `@trellis/pane` driver: CDP client, ax snapshot with stable refs and budgets,
  action vocabulary with batch, error codes, SAFE/APPROVAL/BLOCKED classifier and digest (E16-S02 6, E16-S05 1)
- [ ] T091 [claude] 3 pts, 0 core: `@trellis/canvas` logic modules (stream parser, overlay scheduler, step text,
  input batcher) and the `testdata/apps/shop` test app with recorder (E16-S10 1, E16-S11 1, E16-S09 1)

## Wave 2 (parallel: core front door, two A10 halves, canvas server and page)
- [ ] T092 [claude] 3 pts, ~220: overlord `/canvas/` on :4443: owner-only `WhoIs`, display proxy to overlord aux,
  realm-signed lease and input, approvals decide as `human:<login>` (E16-S15 2, E16-S09 1)
- [ ] T093 [claude] 5 pts, 0 core: A10 controller: `pane.*` agent tools, lease state machine, ledger-first actions
  with before and after frames, approval wait and consume (E16-S02 2, E16-S04 2, E16-S03 1)
- [ ] T094 [claude] 5 pts, 0 core: A10 live loop: watch-driven screencast with ack after publish, overlay and lease
  items, human input to CDP with drop rules and count-only typing records (E16-S03 3, E16-S09 2)
- [ ] T095 [claude] 8 pts, 0 core: overlord aux canvas server and the page: canvas, overlay, side panel with steps,
  approval card, lease bar and buttons, input capture (E16-S03 2, E16-S10 2, E16-S11 1, E16-S17 3)

## Wave 3
- [ ] T096 [claude] 1 pt, ~80: trellisd `[pane]` config and serve wiring, aux `panes.ts`, `trellisd pane list`,
  API implemented flags (E16-S15 1)
- [ ] T097 [claude] 0 pts: e2e008 suite with `--dry`, `docs/e2e008.md`

## After wave 3 (orchestrator)
- [ ] O8j Run e2e008 privileged (LXD overlord as root, LXD minion, shop app container, host as owner device); write
  `docs/e2e008-linux.txt` and the Result section of `spec.md`; sprint-4 to sprint-7 suites stay green.
- [ ] O8k Owner watches one live session on the canvas (take over, hand back, approve one delete) and says yes or no.

## Totals (from `s8_app_control_cards.py --totals`)

| Card | Wave | Points | Stories | Core lines (est / cap) |
|---|---|---|---|---|
| T086 | 1 | 4 | E16-S01 4 | 220 / 280 |
| T087 | 1 | 2 | E16-S01 2 | 200 / 250 |
| T088 | 1 | 3 | E16-S15 3 | 260 / 320 |
| T089 | 1 | 3 | E16-S05 2, E16-S04 1 | 150 / 190 |
| T090 | 1 | 7 | E16-S02 6, E16-S05 1 | 0 / 0 |
| T091 | 1 | 3 | E16-S10 1, E16-S11 1, E16-S09 1 | 0 / 0 |
| T092 | 2 | 3 | E16-S15 2, E16-S09 1 | 220 / 280 |
| T093 | 2 | 5 | E16-S02 2, E16-S04 2, E16-S03 1 | 0 / 0 |
| T094 | 2 | 5 | E16-S03 3, E16-S09 2 | 0 / 0 |
| T095 | 2 | 8 | E16-S03 2, E16-S10 2, E16-S11 1, E16-S17 3 | 0 / 0 |
| T096 | 3 | 1 | E16-S15 1 | 80 / 100 |
| T097 | 3 | 0 | acceptance suite | 0 / 0 |
| wave 0 (orchestrator) | 0 | 0 | contracts | 60 / 60 |
| **Total** | | **44** | | **1190 / 1480** |

| Story | PRD | Slice | Left |
|---|---|---|---|
| E16-S01 | 8 | 6 | 6 |
| E16-S02 | 13 | 8 | 8 |
| E16-S03 | 8 | 6 | 6 |
| E16-S04 | 3 | 3 | 3 |
| E16-S05 | 3 | 3 | 3 |
| E16-S09 | 5 | 4 | 4 |
| E16-S10 | 5 | 3 | 3 |
| E16-S11 | 3 | 2 | 2 |
| E16-S15 | 8 | 6 | 6 |
| E16-S17 | 5 | 3 | 3 |
| **Total** | **61** | **44** | **44** |

- wave 1: 6 cards (T086, T087, T088, T089, T090, T091), 22 points, 830 core lines
- wave 2: 4 cards (T092, T093, T094, T095), 21 points, 220 core lines
- wave 3: 2 cards (T096, T097), 1 points, 80 core lines
- core: estimate 1190 (caps 1480), at the sprint-6 overrun x1.8 2142; headroom 3881
