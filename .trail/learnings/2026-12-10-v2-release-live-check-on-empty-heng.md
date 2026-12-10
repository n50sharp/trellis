---
title: V2 release live check on empty temp root
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_ec983b36
id: l-ee4d2c92
scope: repo
status: active
src: agent
touches:
  - scripts/release.sh
  - scripts/scan_release.py
  - scripts/test_release.py
---

Decided: scripts/live_check.py (stdlib only) unpacks <os>-<arch>/trellisd, policy/, and aux-<os>-<arch>.tar into a fresh trellis-live-* temp root with an empty HOME and isolated runtime/state/logs dirs, boots trellisd serve (--isolation off) and aux-node on free sockets/PORT with 0, 1, and 3 agent profiles (agents/*.toml), polls trellisd doctor --json up to 60 s, stops both processes, scans the temp runtime dir (state + logs) via scripts/scan_release.py, and always removes the temp root in finally. Reused VAOS mission-control/scripts/export_release.py live_check and free_port pattern (0/1/3 profiles, minimal env, temp cleanup); ruled out running trellisd serve alone without aux-node because trellisd does not read agents/*.toml profiles and doctor skips aux checks unless --aux-socket is given. scripts/release.sh runs live_check.py after scan_release.py and before SHA256SUMS whenever NO_AUX=0 and host binaries exist, never gated on --allow-dirty. Watch out: scripts/test_release.py:test_aux_bundle_signed_tarred_and_summed stages a stub 'echo fake-node' without --no-aux (not in owns:).
