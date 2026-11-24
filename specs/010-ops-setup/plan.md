# Plan 010: Set up and see it — operations pages and setup first (sprint 11)

Why: Cheng, 24 Nov: "I wanted to see the product in action first, the extra capability can come later. That mean ui
and setup first." and "dont give me the full dashboard. I want to focus on operations pages." The order and the
story list are `docs/plan-ui-setup-first.md` (APPROVED 24 Nov, "start" = recommended answers); its Sprint 11 table
and exit test are the scope. Demo: the Linux box as overlord, ryzen (Windows) as the only minion. Spec: `spec.md`;
cards: `tasks.md` and `../../scripts/s11_ops_cards.py` (dry-run; `--dry`, `--totals`, `--show T1NN`). Prototype
mode: normal path plus a few core tests, no hardening, no extreme edge cases. Any website may be opened (no
approved-site list).

**Builder line:** every card on t3-claude except the two low-risk UI cards T131 (tab trim) and T132 (calm cards)
on t3-agy, 2 of 14 = 0.14 (owner standing order "mostly claude, some agy", 10-20%; `check()` asserts the share).
Core, Windows, e2e, packaging and the wave-0 contracts card stay on t3-claude.

## Size
**32 points, 14 cards** (approved plan: 34; two recounts below, both owner questions, and the phone view moved
later by the owner, -3). Core estimate 800 lines
(caps 1,010); at the sprint-8 overrun x2 that is 1,600 on top of 40,353 today (Windows count, `bash
scripts/core_size.sh` at 1a4f61b) = 41,953 of the 45,000 ceiling.

| Wave | Cards | Points | What |
|---|---|---|---|
| 11.0 | T121 | 0 | shared contracts, stubs and mount points (one card, first, alone) |
| 11.1 | T122-T130 (9) | 25 | fleet stop, setup core, first-run page, Machines, Approvals, Stop button, doctor, installers, Windows pane launch |
| 11.2 | T131-T132 (2) | 4 | tab trim, calm cards (over the wave-1 pages) |
| 11.3 | T133-T134 (2) | 3 | Windows lane of e2e008/e2e009, implemented flags + owner setup guide |

## Moved to a later sprint (owner change, Cheng 24 Nov)
"Push the phone build later. Focus on computer." The phone view of the operations pages (E17-S07o, 3 points, the
S44 mockup, the old card T132) leaves sprint 11 and goes with the rest of E17-S07 (release 2, next planned with the
sprint-14 admin pages unless the owner pulls it earlier). Sprint 11 is desktop only: no card carries a phone or
375 px requirement (`check()` refuses one), the exit test drops its "repeat on the phone" step, and the orchestrator's
375 px screenshot run is dropped. Points 35 -> 32; cards 15 -> 14 (renumbered: calm cards T132, Windows lane T133,
finish T134); the agy pair is now T131 (tab trim) and T132 (calm cards), share 0.14.

## Recounts against the approved plan (current-state map, main 1a4f61b, 24 Nov)
| Story | Plan | Now | Evidence |
|---|---|---|---|
| E29-S02 approval expiry | 3 missing | **1** (show it) | the broker already expires and records `approval_expired` (`core/internal/broker/service.go:414-475`, `appact.go:18` TTL 120 s, started at `core/cmd/trellisd/serve_broker.go:54`); schema has it (`schema/v1/events.json:892`); chat projects it as "expired" (`aux/packages/mission/src/chat/project.ts:230-275`). Left: `expires_at` on the request and the countdown/expired card. |
| E27-FLEET stop reaches every minion | "not verified; if node-local only, add about 3" | **+3** | node-local: `core/internal/api/ops.go:50-75` refuses scope fleet ("not available in M1"); no overlord code sends `node.kill` (grep); no resume kind in `schema/v1/fleet/kinds.json`. Minions already apply `node.pause`/`node.kill` (`core/internal/fleetd/scopes_minion.go:82`). |
| E17-S02 first-run | 5 missing | 5 | confirmed: no setup/claim code; `owner_login` only from config (`core/cmd/trellisd/pane.go:188`); the canvas front door mounts only when the owner is set (`pane.go:201,214`); invites minted only by the CLI (`fleet.go:469-570`). |
| E16-S01w Windows launch | 2 missing | 2 | `core/internal/pane/wrap_other.go:18` "Linux only in sprint 8"; pack linux64 only (`packaging/platform-pack.json:4`). |
| E18-S04 Machines | 5 missing | 5 | `fleet.status` has nodes + health and is aux-allowed (`core/internal/api/api.go:155`, `fleetd/ops.go:20-70`); no UI (`tabs-builtin.mjs:68`). |
| E36-S08a tabs | 2 | 2 | `tabs-builtin.mjs:65-73` nine tabs, six "Coming in a later sprint"; also found: `static/sidepanel.test.mjs` never runs (the package glob is `src/**/*.test.ts`, only kanban/tabs are imported by `src/kanban/static.test.ts`); T131 adds its shim. |
| E24-S05 doctor, E24-S07 uninstall, E17-S04, E27-UI, E17-S05o, W-LANE | as plan | as plan | confirmed by grep (no 10013/disk checks in `doctor.go`; uninstall keeps `trellis-a-*` users; no stop control in mission/canvas static). |

## Stop path (verified, the one technical question the plan left open)
`stop.set` on the overlord writes only `<state>/stop.json` on the overlord. The fleet channel already has
`node.pause` and `node.kill` (O2M, scope `pause_kill`, granted by default, `core/internal/registry/registry.go:50`)
and each minion maps them to its local stop with kill in flight, which kills its launches and panes. Missing: the
sender on the overlord, a way to clear the minions (`node.resume`), and an owner route the page can call (`stop.set`
is admin-only, `core/internal/api/api.go:172`, so the aux page cannot call it). Wave 0 adds the kind and the hook;
T122 adds the fan-out and `/ops/stop`.

## Owner questions (DECIDED by the orchestrator 24 Nov on the recommended answers, per the owner's "start"; reported to the owner)
1. Sprint 11 is **32** points: the approved 34, E29-S02 3 → 1 (expiry already in core), fleet stop +3 (stop was
   node-local), phone view -3 (owner 24 Nov). **Accept 32.** Alternative: keep E29-S02 at 3 as approved (34).
2. The first-run needs one command on the overlord box (`sudo trellisd setup`, prints a one-time link) because the
   owner login is unknown before it. **Yes, one command.** Alternative: the first device to open the page claims
   it (no command, but anyone on the tailnet could claim a fresh overlord).
3. Stop also pauses the overlord's own agents and is cleared only by Resume on the page (or `trellisd stop --clear` on each machine).
   **Yes.**

## Decisions taken for the build (no owner input needed; recorded)
- D1. The Windows browser runs with its own sandbox off (`--no-sandbox`) inside the Trellis sandbox, as on Linux.
- D2. Offline minions are not retried by fleet stop (prototype); the banner lists them with the error.
- D3. The claim token lives 15 minutes; the install line 24 hours (the `node invite` default).
- D4. The pinned win64 browser is installed by `install.ps1` from the overlord's get dir, not downloaded by
  trellisd at launch; the orchestrator records the win64 hashes in `packaging/platform-pack.json` before wave 1
  (O11b), since builders have no network.
- D5. Doctor does not probe 4443/4222 on the OS (they are tsnet ports); it checks the loopback bind instead.

## Orchestrator work (0 points)
- O11a before wave 0: the "Before this sprint" runs of spec 010 (e2e008 green, O10b, O10c, God's Eye View reachable
  from ryzen).
- O11b before wave 1: download `chrome-headless-shell-win64.zip` of the pinned version
  (`https://storage.googleapis.com/chrome-for-testing-public/158.0.8127.36/win64/chrome-headless-shell-win64.zip`),
  record `chromium_win64` {url, sha256, binary_path, binary_sha256} in `packaging/platform-pack.json`, put the zip in
  the release cache `scripts/release.sh` reads, commit.
- O11c after wave 1: run `scripts/priv-win-sys.sh` on ryzen for `internal/pane` and `internal/supervisor` (T130),
  `test-install.ps1` and an install/uninstall round on ryzen (T129), `trellisd doctor` on ryzen (T128).
- O11d after wave 2: desktop screenshots of every operations page (headless Chromium), vision check against
  S40-S43.
- O11e after wave 3: e2e008 and e2e009 Windows lane on ryzen (`bash scripts/e2e008-win.sh`, `bash
  scripts/e2e009-win.sh`), logs in `docs/e2e008-windows.txt`, `docs/e2e009-windows.txt`; then the owner's exit
  test (spec 010 scenario 9).

## Risks
- Windows pane launch is the one unproven piece for the demo (handle list under `CreateProcessAsUser`, Defender on).
  It is in wave 1 so the host runs (O11c) start early; there is no Linux-minion fallback (decision 1 of the plan).
- The claim flow edits the core config at runtime; a failed write leaves the owner unset (the page says so).
- Nine parallel cards in wave 1: the shared files (`api.go`, `ops.go`, `main.go`, `pane.go`, `overlord.go`,
  `index.html`, `missions.ts`, `aux-api.json`) are all wave-0 owned, so wave 1 has disjoint owns (`check()`).
- The live e2e runs may still turn up fixes; the sprint's spare room (32 of the ~48-point norm) is for them.
