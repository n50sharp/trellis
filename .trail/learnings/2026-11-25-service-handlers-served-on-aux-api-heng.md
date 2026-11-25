---
title: Service handlers served on aux API via extraHandlers holder
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_479ccc5d
cost: { minutes: 4, tokens: 50357 }
id: l-7a872496
scope: repo
status: active
src: agent
---

Decided: startAuxApiServer (api.ts) takes optional extraHandlers {handlers} read per client connection; main.ts passes a holder it fills with startServices().handlers (fleet.tasks.*, mission.create/plan/plan_edit/start, finding) after the server starts, because the services need the server's socket path for runTurn. Ruled out: registering inside startServices (needs api.ts internals) and passing handlers up front (chicken-and-egg with socketPath). Watch out: holder is read when a client connects, so clients connected before it is filled miss the handlers; built-in methods are registered first and win on name clash. api.ts was outside owns; the reviewer asked for the expansion. Test: main_wiring.test.ts 'aux API serves the service handlers'.
