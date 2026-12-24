---
title: "The source folder is auxiliary, the installed folder is still aux"
author: Heng
date: 2026-12-24
branch: sf/trellis-harness/t_7fd2c55e
cost: { minutes: 1, tokens: 0 }
id: l-a95395e5
scope: repo
status: active
replaces: l-d112f860
src: agent
touches:
  - scripts/test_windows_names.py
  - scripts/ci.sh
  - core/internal/release/release.go
  - core/cmd/trellisd/serve_proc.go
  - core/internal/install/isolation.go
  - core/internal/policy/builtin/hardline.cedar
  - core/internal/sandbox/sandbox.go
  - auxiliary/packages/skills/src/risk.ts
  - scripts/ryzen-test.sh
  - scripts/ryzen_test_lib.py
---

Decided: only the source folder was renamed, because git on Windows refuses a path called aux. scripts/test_windows_names.py (scripts/ci.sh finds it by its name) fails on any tracked path Windows cannot hold.
Still aux on purpose: the folder on an installed machine (core/internal/release/release.go, core/cmd/trellisd/serve_proc.go activeAuxSlot, core/internal/install/isolation.go, core/internal/policy/builtin/hardline.cedar, core/internal/sandbox/sandbox.go), the principal, bundle kind, event origin and restart target, the package names, aux-<os>-<arch>.tar, TRELLIS_E2E_AUX_DIR, and the names inside a backup.
Both names are accepted in two places: classifyChange in auxiliary/packages/skills/src/risk.ts (an older machine still proposes changes under aux/, which must stay T2) and the Ryzen runner (scripts/ryzen-test.sh AD, scripts/ryzen_test_lib.py SOURCE_DIRS), which also tests branches cut before the rename. Its vendor cache is kept by content, so an earlier copy lies under aux/ and serves auxiliary/.
Ruled out: blind search and replace. filepath.Join(root, "aux") is the installed folder, filepath.Join(repoRoot, "aux") was the source.
Watch out: offenders() in bench/source-score/test/no-product-import.test.mjs and bench/explore-score/test/no-product-import.test.mjs returns an empty list for a missing folder, so a missed rename there passes silently.
Not done here: aux.toml in the Windows config folder and the staged aux.tgz of scripts/e2e007-win.sh to e2e009-win.sh are reserved names too (reserved with an ending). docs/spec, docs/research, docs/review, docs/spikes and docs/ux/v0117/d66-check.mjs still name the old source path.
