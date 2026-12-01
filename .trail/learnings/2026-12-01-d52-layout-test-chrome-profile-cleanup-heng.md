---
title: "d52 layout test: Chrome profile cleanup must not fail the test"
author: Heng
date: 2026-12-01
branch: main
id: l-f904835f
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/ui/d52.static.test.ts
---

decided: d52.static.test.ts cleans the temp Chrome profile with rmSync maxRetries and swallows errors; after proc.kill() Chrome can still be writing, giving ENOTEMPTY that failed the gate on unrelated cards (t_85404feb, t_51ca8ee3) on a busy host. watch out: any headless-Chrome test that rmSyncs its user-data-dir right after kill() has the same race.
