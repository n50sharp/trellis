---
title: "Unrun tests now run: aux-sdk glob, static bridge, sign-artifact in ci.sh"
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_fcd7d01a
cost: { minutes: 8, tokens: 56731 }
id: l-c0093ac3
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-sdk/package.json
  - aux/packages/mission/src/ui/static_unbridged.static.test.ts
  - scripts/ci.sh
  - aux/scripts/sign-artifact.test.mts
---

Decided: aux-sdk test script is now node --test "src/*.test.ts" (was only index.test.ts, so jsonrpc/log/redact/fingerprint/etc never ran: 43 -> 90 tests). Five mission static pages (assist-panel-r148b, context-meter, sample-tag-css, terminal-restore, version-label) are imported by one bridge src/ui/static_unbridged.static.test.ts (mission 3170 -> 3187). scripts/ci.sh runs aux/scripts/sign-artifact.test.mts next to needle.test.mts (5 tests pass). None had drifted: no todo marks needed. Ruled out: one bridge per file (card said one bridge). restart.test.mjs looks unbridged by name but live-feed.test.mjs imports it. Watch out: a new static/*.test.mjs still needs a bridge import or it silently never runs; ryzen-test.sh only runs packages/<name> pnpm test, so aux/scripts tests are only exercised by ci.sh (I ran sign-artifact on Ryzen via a scratch copy of the script).
