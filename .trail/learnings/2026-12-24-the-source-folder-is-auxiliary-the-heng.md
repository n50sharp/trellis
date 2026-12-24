---
title: "The source folder is auxiliary, the installed folder is still aux"
author: Heng
date: 2026-12-24
branch: sf/trellis-harness/t_7fd2c55e
cost: { minutes: 8, tokens: 292899 }
id: l-d112f860
scope: repo
status: active
src: agent
touches:
  - auxiliary/package.json
  - auxiliary/packages/agent-runtime/package.json
  - auxiliary/packages/agent-runtime/src/arg_text.test.ts
  - auxiliary/packages/agent-runtime/src/arg_text.ts
  - auxiliary/packages/agent-runtime/src/background/handover_job.ts
  - auxiliary/packages/agent-runtime/src/background/jobs.ts
  - auxiliary/packages/agent-runtime/src/background/jobs/failure_notes.test.ts
  - auxiliary/packages/agent-runtime/src/background/jobs/failure_notes.ts
  - auxiliary/packages/agent-runtime/src/background/jobs/health_rollback.test.ts
  - auxiliary/packages/agent-runtime/src/background/jobs/health_rollback.ts
---

Decided: only the folder in the source tree was renamed, because git on Windows refuses a path called aux. scripts/test_windows_names.py (found by scripts/ci.sh through its name) fails when any tracked path is a reserved name with or without an ending, has a forbidden character, ends in a dot or space, or differs from another only in case.
Still called aux on purpose: the folder on an installed machine (core/internal/release/release.go NewManager and ReadStatus, core/cmd/trellisd/serve_proc.go activeAuxSlot, core/internal/install/isolation.go, core/internal/policy/builtin/hardline.cedar, core/internal/sandbox/sandbox.go), the principal, bundle kind, event origin and restart target, the package names aux-node and aux-sdk, the bundle file aux-<os>-<arch>.tar, the env name TRELLIS_E2E_AUX_DIR and the names inside a backup (core/internal/backup/backup.go bkAuxConfig).
Two places take both names: classifyChange in auxiliary/packages/skills/src/risk.ts (a machine on an older version still proposes a change under aux/, which must stay T2) and the Ryzen runner (scripts/ryzen-test.sh AD, scripts/ryzen_test_lib.py SOURCE_DIRS), because a branch cut before the rename is still tested with it. The vendor cache on Ryzen is kept by content, so a copy sent earlier lies under aux/ and is used for auxiliary/.
Ruled out: a blind search and replace. In Go tests filepath.Join(root, "aux") is the installed folder while filepath.Join(repoRoot, "aux") was the source; read each hit.
Watch out: tests that walk the source folder and return an empty list when it is missing pass without checking anything (offenders in bench/source-score/test/no-product-import.test.mjs and bench/explore-score/test/no-product-import.test.mjs), so a missed rename there is silent.
Not done here: aux.toml, aux.log and the staged aux.tgz of scripts/e2e007-win.sh to e2e009-win.sh are reserved names on Windows too (reserved with an ending); docs/spec, docs/research, docs/review, docs/spikes and docs/ux/v0117/d66-check.mjs still name the old source path.
