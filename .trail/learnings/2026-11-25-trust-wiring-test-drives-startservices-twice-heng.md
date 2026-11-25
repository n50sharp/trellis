---
title: trust wiring test drives startServices twice
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_9bfec6eb
cost: { minutes: 3, tokens: 83219 }
id: l-5ffbbc3a
scope: repo
status: active
src: agent
---

Decided: trust_wiring.test.ts runs startServices as overlord (real canvas socket) and as minion (real PaneController + fakeCore) with an in-memory fleet.send link; wireTrust* 'called once' is proved by effects (one setModeGate install, one mission.mode subscription, web.trust set, one mission.mode push) because ESM exports cannot be spied. Ruled out: mocking the wire modules. Watch out: pnpm install is needed in a fresh worktree; TS parameter properties are unsupported in node strip-only mode.
