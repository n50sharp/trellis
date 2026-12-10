---
title: Update and restart wait for an idle machine; install.sh refuses a downgrade
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_0cd8100e
cost: { minutes: 11, tokens: 161293 }
id: l-2ce3f40b
scope: repo
status: active
src: agent
touches:
  - packaging/get/install.sh
  - aux/packages/aux-node/src/restart_idle.test.ts
  - aux/packages/fleet/src/minion/update_idle.test.ts
  - scripts/test_install.py
  - core/internal/release/apply.go
  - aux/packages/fleet/src/minion/update.ts
  - aux/packages/aux-node/src/restart.ts
  - aux/packages/aux-node/src/wire_tail_minion.ts
  - aux/packages/aux-node/src/background_gate.ts
  - aux/packages/mission/static/restart.mjs
---

## Decided
- fleet/src/minion/update.ts owns the shared idle wait: waitForIdle(busy, {capMs, pollMs, now, sleep}) returns [] when idle or what still runs at the cap (IDLE_CAP_MS = 30 min); notIdleLine('restarted'|'updated', running) gives the plain line 'not restarted: a chat turn is running; say restart now to do it anyway'. aux-node/src/restart.ts imports it (no second copy).
- createUpdater takes busy(); onOffer waits for idle right after intake.pause() and BEFORE the drain_s fleet-task drain/cancel, so giving up at the cap cancels nothing. Cap -> update_result phase failed, error = notIdleLine('updated'), intake resumed. An offer with now: true skips the wait. No busy dep = old behaviour (update.test.ts).
- Busy comes from this process's gate: restart.ts machineBusy(gate) = busyReasons() (turn -> 'a chat turn', mission -> 'a mission step', learning) + 'a background job' when gate.held. wire_tail_minion.ts passes it as the updater's busy (default nodeBackground().gate); createRestartHttpHandler and createToolRestartBridge default to it too, so overlord and minion (each mounts /ops/restart) read their own gate with no change to wire_ui_*.
- /ops/restart POST waits in the request (the page keeps its loader), 409 E_CONFLICT with the plain line + running[] at the cap; body now: true skips. A restart with node set (another machine) is not held by this machine's work.
- createToolRestartBridge: the tool runs inside the asking agent's own turn, so waiting in place waits for itself; when busy it answers at once ('Restarts when a chat turn ends (at most 30 minutes). Say restart now to do it anyway.') and restarts in the background once idle, or notify(line) at the cap.
- packaging/get/install.sh check_downgrade: installed version from `$BIN/trellisd version` (2nd field), new version from the checked .deb name trellis_<ver>_<arch>.deb; ver_lt compares dot parts by leading digits (port of VAOS vaos_upgrade.py vkey/check_path). Exit 9 with 'Kheira <installed> is installed; this is <new>. Not installed (downgrade). Use --allow-downgrade to do it anyway.' before anything is written. Same version and non-numeric versions (dev) pass.
## Tried and ruled out
- gate.isOpen() as the idle test: its 60 s settle window and CPU-load rule are for starting background work; a fresh process is 'not open' for 60 s and a restart would wait after every turn for nothing.
- Answering the HTTP restart at once and waiting in the background: the page (mission/static/restart.mjs) treats 200 as 'restarting' and polls for reconnect, which would succeed at once against the still-running node.
- vkey's 'join all digits of a part': 1.1.1-rc1 reads as 1.1.11; install.sh takes leading digits only.
## Watch out
- The signed path already refuses a downgrade (core/internal/release/apply.go checkCoreArtifact, release.go Stage/Activate EStaleEpoch); a .deb re-run (packaging/linux/postinst, dpkg -i) still has no version check (not in this card).
- createToolRestartBridge is not mounted on the live tool core yet (tools/src/restart.ts core.restart); 'update now' for an offer needs the overlord to send now: true (not wired).
