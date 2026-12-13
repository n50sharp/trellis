---
title: M8b version manifest lookup
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_7a0bc517
id: l-9fc9607c
scope: repo
status: active
replaces: l-2766e9a8
src: agent
touches:
  - aux/packages/mission/src/web/version.ts
  - scripts/test_release.py
---

Decided: defaultAuxManifestPath in aux/packages/mission/src/web/version.ts checks ../../../../manifest.json (4 levels up, repo aux/packages/ layout) then ../../../../../manifest.json (5 levels up, bundle root from node_modules/@trellis/mission/src/web/version.js), returning the first that exists. Ruled out: changing the bundle layout. Watch out: scripts/test_release.py asserts node_modules/@trellis/mission/src/web/version.js can reach manifest.json at 5 levels up.
