---
title: "cu33: offer desktop_program regardless of session-start computerUse"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_01a7866e
id: l-307ddca7
scope: repo
status: active
src: agent
touches:
  - aux/packages/tools/src/desktop_program.ts
  - aux/packages/agent-runtime/src/session_store.ts
---

Decided: in aux/packages/tools/src/desktop_program.ts:96, available() now checks only desktop(ctx) instead of calling why(ctx) which also required ctx.computerUse === true. Reason: aux/packages/agent-runtime/src/session_store.ts:308 calls toAgentTools()/available() at session start when activeTurn is undefined, so computerUse (lines 268-271) is false and desktop_program was left out of every session. Ruled out: changing session_store.ts to rebuild tools per turn (larger change than needed). Watch out: desktop_program.run() still calls why(ctx) and refuses non-computer_use models with E_UNAVAILABLE. Not done: Ryzen live Notepad run m1/m2 (out of scope; cu35 fixes the missing Format menu in m1).
