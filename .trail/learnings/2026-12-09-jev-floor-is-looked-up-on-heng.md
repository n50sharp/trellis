---
title: JEV floor is looked up on major.minor of the served model id
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_5fd8f4ba
cost: { minutes: 3, tokens: 61905 }
id: l-bb965a39
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/fast_version.test.ts
  - aux/packages/agent-runtime/src/fast.ts
  - aux/packages/agent-runtime/src/fast.test.ts
---

Decided: createFastDecider (aux/packages/agent-runtime/src/fast.ts) reads the confidence floor through floorFor(model), not FAST_FLOORS[model]. floorFor drops a typesafe/ or ~typesafe/ prefix, tries the exact name (jev-latest), then parses ^jev-<major>.<minor>[.<patch>][-free]$ and looks up jev-<major>.<minor>. Why: api.typesafe.ai has served 'jev-1.14.0' since 22 Oct, FAST_FLOORS only had 'jev-1.14', so every choose() ended as fallback unknown_model (effibit01 8 Dec: 37 calls, 37 fell back). FAST_FLOORS now holds only canonical keys (jev-latest, jev-1.13, jev-1.14). yesno uses floorFor for the floor it records (still never falls back on model, as before). Reused: Hermes plugins/hermes-jev/jevkit/policy.py version_of()/drifted() (compare on the parts both name, so jev-1.13-free matches jev-1.13.0); pi-ai has no version compare. Ruled out: prefix match on the raw string (jev-1.140 would match jev-1.14) and taking any jev-1.x (a new minor is untested; must fall back). Watch out: a new served major.minor (jev-1.15.0, jev-2.0.0) still falls back unknown_model until a row is added to FAST_FLOORS; the audit event jev_model keeps the exact served id, so the shadow report can see which version answered. Tests: src/fast_version.test.ts.
