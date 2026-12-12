---
title: "Affected test set: lanes and fail-safe rules"
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_5e3af691
cost: { minutes: 7, tokens: 108960 }
id: l-9eb81369
scope: repo
status: active
src: agent
touches:
  - scripts/test_test_tiers.py
  - scripts/test_tiers.json
  - scripts/test_tiers.py
  - docs/test-tiers.md
  - scripts/release.sh
---

Decided: scripts/test_tiers.py maps changed paths to packages via scripts/test_tiers.json (dirs + direct deps per package, core lane = go, shared lane = everything, ignore lane = nothing) and adds transitive dependents (affected(), dependents_of()). A path in no lane returns every lane, never a skip. --changed-from diffs against the working tree and exits 2 with empty output on a bad commit, so a merge check cannot read a failure as 'nothing to test'. Output is bare names (ryzen-test.sh style, 'go' for core); --filter-args gives kheira-accept form. Ruled out: pnpm --filter '...[sha]' (needs pnpm on the merge box, knows neither core nor the shared lane); a no-test lane for docs/ or scripts/*.sh (package and go tests read docs/spec/*, docs/78-v110-design.md, scripts/release.sh); only scripts/*.py, .trail/, .sf/ and the two tiers files are ignored. Watch out: --check (also run in test_test_tiers.py) fails when a package.json dependency or an @trellis/* import in sources is missing from the map, so update scripts/test_tiers.json in the same commit as any new package or dependency. The kheira-accept --affected hunk and the merge-check line live outside this repo; they are printed in docs/test-tiers.md.
