---
title: "Affected test set: the map and runner scripts are never ignored"
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_5e3af691
cost: { minutes: 7, tokens: 57655 }
id: l-0ff40e08
scope: repo
status: active
replaces: l-9eb81369
src: agent
touches:
  - docs/test-tiers.md
  - scripts/test_tiers.json
  - scripts/test_tiers.py
  - scripts/ryzen_test_lib.py
  - scripts/ryzen-test.sh
---

Decided: the ignore lane is only .trail/, .sf/, scripts/v*_cards.py (kanban plan files) and docs/test-tiers.md (scripts/test_tiers.json). Every other scripts/*.py, including scripts/test_tiers.json, scripts/test_tiers.py and scripts/ryzen_test_lib.py, falls in 'unknown' and runs every package, because they decide which tests run and neither gate (ryzen-test.sh <set> at merge, kheira-accept per package) runs scripts/test_*.py, so an ignored map edit would under-test every later merge silently. Also decided: the merge check runs 'test_tiers.py --check' first (docs/test-tiers.md wiring 2), so a stale map fails loud. Rest of the earlier learning stands: lanes + transitive dependents in affected(), unknown path = every lane, --changed-from exits 2 on a bad commit, no pnpm --filter, docs/ and scripts/*.sh stay unignored (specs and release.sh are read by tests). Watch out: update scripts/test_tiers.json with any new package or dependency in the same commit; docs/test-tiers.md measurement lacks the T7 testrun line only because the harness copy /home/ngom/trellis-demo/ryzen-test.sh has no testrun_line call (repo scripts/ryzen-test.sh:188 has it).
