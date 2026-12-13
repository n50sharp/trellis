---
title: M8b version manifest lookup
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_7a0bc517
id: l-2766e9a8
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/web/version.test.ts
  - aux/packages/mission/src/web/version.ts
  - scripts/test_release.py
---

Decided: defaultAuxManifestPath in aux/packages/mission/src/web/version.ts checks ../../../../manifest.json (repo packages/ layout) then ../../../../../../manifest.json (bundle node_modules/@trellis/mission layout), returning the first that exists. Ruled out: changing the bundle layout. Watch out: test_release.py now asserts node_modules/@trellis/mission/src/web/version.js can reach manifest.json at 6 levels up.
