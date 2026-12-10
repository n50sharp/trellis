---
title: "Code that tools needs from skills lives in aux-sdk, never a relative import"
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_da6357bb
cost: { minutes: 7, tokens: 18214 }
id: l-3a5c97bb
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-sdk/src/index.ts
  - aux/packages/aux-sdk/src/relocated_r1.test.ts
  - aux/packages/aux-sdk/src/scan.ts
  - aux/packages/aux-sdk/src/skill_meta.ts
  - aux/packages/aux-sdk/src/yaml.ts
  - aux/packages/memory/src/skill_runs.ts
  - aux/packages/skills/src/scan.ts
  - aux/packages/skills/src/spec.ts
  - aux/packages/skills/src/versions.ts
  - aux/packages/skills/src/yaml.ts
---

Decided (v1.1.0 R1): the installed bundle copies each @trellis package into another package's node_modules, so a non-test import like '../../aux-sdk/src/x.ts' works in the repo and breaks after install (~/trellis-demo/check-linked-imports.sh). memory/src/skill_runs.ts and skills/src/versions.ts import failureFingerprint/skillHash from '@trellis/aux-sdk' (aux-sdk/src/index.ts exports the fingerprint helpers). @trellis/tools cannot import @trellis/skills (skills depends on tools: a cycle), so the pure helpers tools needs moved into aux-sdk: aux-sdk/src/yaml.ts (parseYaml, splitFrontmatter, YamlError), aux-sdk/src/scan.ts (scanText, scanPackage, shouldAllowInstall), aux-sdk/src/skill_meta.ts (liftMetadata, KHEIRA_KEYS, isYamlMap). skills/src/yaml.ts, scan.ts and spec.ts only re-export them, so importers of @trellis/skills stay unchanged; aux-sdk/src/relocated_r1.test.ts checks the re-exports are the same function objects. Ruled out: copying the helpers into tools (two sources drift) and a tools->skills package dependency (cycle). Reuse: nothing in Hermes or pi fits a code move (scan.ts already ports Hermes tools/skills_guard.py). Watch out: the check only sees packages linked under packages/*/node_modules/@trellis, so in a fresh worktree run 'pnpm install --offline --frozen-lockfile' in aux/ first, or it passes vacuously with 'basename: missing operand'. aux-sdk's test script runs only src/index.test.ts, so a new aux-sdk test file runs only when index.test.ts imports it. Edit the parser and scanner in aux-sdk, never in skills. Packages that are not linked (agent-runtime, aux-node, mission) still use relative paths into aux-sdk and skills; switch them to '@trellis/aux-sdk' if one becomes a dependency of another package.
Decided (v1.1.0 R1 rework): memory/src/redact.ts re-exported REDACTED, redactForFleet and Redacted with 'export ... from "../../aux-sdk/src/redact.ts"'. Node resolves export-from the same way as import, so it breaks the installed bundle the same way; it now re-exports from '@trellis/aux-sdk', and aux-sdk/src/index.ts exports REDACTED, redactForFleet and type Redacted (aux-sdk/src/redact.ts stays the one redaction module). aux-sdk/src/relocated_r1.test.ts checks memory's re-export is the aux-sdk function. Ruled out: moving redact.ts into memory (fleet and other aux-sdk users need it). Watch out: when hunting cross-package paths, grep for 'from "../../' on both import and export lines; ~/trellis-demo/check-linked-imports.sh catches both forms, an import-only grep misses re-exports.
