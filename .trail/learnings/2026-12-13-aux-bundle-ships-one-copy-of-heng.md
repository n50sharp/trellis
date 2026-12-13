---
title: "aux bundle ships one copy of each workspace package, under node_modules/@trellis"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_dd86b489
cost: { minutes: 26, tokens: 184076 }
id: l-9e341bb4
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/agents.ts
  - scripts/live_check.py
  - scripts/release-strip-workspace.cjs
  - scripts/release.sh
  - aux/packages/aux-node/src/agents.test.ts
  - scripts/test_live_check.py
  - scripts/test_release.py
  - aux/packages/mission/src/web/version.ts
---

Decided (v1.2.0 M8, R206/R207): scripts/release.sh layout_aux_workspace removes every node_modules/@trellis link or copy in the aux bundle (pnpm's hoisted links and the nested copies cp -RL makes of each package's dev links), moves packages/<dir> to node_modules/@trellis/<dir>, and strips it to .js (scripts/release-strip-workspace.cjs). The bundle has no packages/ dir. Directory names equal package names, so the 315 relative imports (../../memory/src/x.js) and the name imports (@trellis/memory) reach the same files, with no import rewritten. Measured with a module load hook on aux-node agents/memory/background/minion_pages/api: v1.1.2 bundle loaded 510 files for 333 modules (62 modules loaded more than once, aux-sdk 9 times); the new layout loads 352 files for 352 modules. Our code in the tar went from about 28 MB to about 10 MB before test pruning. aux-node/src/agents.ts agentEntrypointFor() picks agent-runtime main.js or main.ts from its own file's extension. The strip script now rewrites EVERY relative path string ending in .ts to .js, not only import specifiers: mission/src/voice/engine.ts new URL('./engine_worker.ts') and aux-node/src/background.ts BACKGROUND_ENTRYPOINT need it. Starter skills now ship at <bundle>/skills/starter, the candidate skills_home.ts starterSkillsSource finds from node_modules/@trellis/aux-node/src (../../../../); starter-skills/ is gone. live_check.py starts node_modules/@trellis/aux-node/src/main.js and refuses the old layout. Ruled out: converting the relative imports to package names (not needed for one copy, out of scope); keeping packages/ for the entry points (that is the second copy). Watch out: the aux start command in the harness/installer (Linux unit ExecStart, Windows aux-run.cmd) must point to <slot>/node_modules/@trellis/aux-node/src/main.js; this repo does not hold them, and core/e2e e2e008/e2e009 still name packages/aux-node/src/main.ts (outside this card). Anything that finds the bundle root by a fixed ../ count from its own file is now one level deeper: mission/src/web/version.ts DEFAULT_AUX_MANIFEST (../../../../manifest.json) now points at <bundle>/node_modules/manifest.json, so that last-resort version fallback (after core.hello and release state) finds nothing until version.ts is fixed (not done; outside this card). A new runtime .ts path must be a relative string literal or built from the module's own extension, or it breaks in the bundle.
