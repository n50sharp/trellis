---
title: Aux bundle in release and installers
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_5ddb909e
cost: { minutes: 12, tokens: 43891 }
id: l-10b9c9df
scope: repo
status: active
src: agent
touches:
  - packaging/platform-pack.json
  - scripts/release.sh
  - scripts/test_release.py
---

Decided: release.sh builds aux-<os>-<arch>.tar plus aux-<os>-<arch>.sig.json (kind aux over manifest.json) and the installers fetch both, check them against the pinned SHA256SUMS and run trellisd ctl stage --activate. The Node runtime comes from TRELLIS_RELEASE_CACHE by cache_file in platform-pack.json (node_linux64, node_linux_arm64, node_win64); an empty sha256 means unchecked until the orchestrator fills it. Ruled out: signing the tar itself, because Manager.Stage verifies the signature over manifest.json, not the archive. Watch out: scripts/test_release.py clones the repo, so existing cases need --no-aux or they fail with a missing node runtime; the bundle holds node or node.exe at its root and the supervisor does not read it yet. ctl stage trusts every key id in owner-keys.json for kind aux, and fails without that file.
