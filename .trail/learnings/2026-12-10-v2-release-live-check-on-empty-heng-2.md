---
title: V2 release live check on empty temp root and skip opt-out
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_ec983b36
id: l-f85679fc
scope: repo
status: active
replaces: l-ee4d2c92
src: agent
touches:
  - scripts/live_check.py
  - scripts/release.sh
  - scripts/test_live_check.py
  - scripts/test_release.py
---

Decided: scripts/live_check.py (stdlib only) unpacks <os>-<arch>/trellisd, policy/, and aux-<os>-<arch>.tar into a fresh trellis-live-* temp root with an empty HOME and isolated runtime/state/logs dirs, boots trellisd serve (--isolation off) and aux-node on free sockets/PORT with 0, 1, and 3 agent profiles (agents/*.toml), polls trellisd doctor --json up to 60 s, stops both processes, scans the temp runtime dir (state + logs) via scripts/scan_release.py, and always removes the temp root in finally. Reused VAOS mission-control/scripts/export_release.py live_check and free_port pattern (0/1/3 profiles, minimal env, temp cleanup); ruled out skipping live_check on --allow-dirty because dirty-tree dev releases still need the empty-machine boot gate, and ruled out silent skipping on cross-builds. Added explicit --no-live-check (NO_LIVE_CHECK=1) in scripts/release.sh and one-line skip notices for --no-live-check, --no-aux, and missing host <os>/<arch> bundle in $OUT. Watch out: scripts/test_release.py:test_aux_bundle_signed_tarred_and_summed (not in owns:) still stages a stub 'echo fake-node' without --no-live-check and fails until owns: is widened to update scripts/test_release.py.
