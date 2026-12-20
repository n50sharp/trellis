---
title: cu8d allowed-apps list lives on Owner and AI page
author: chiefengineer
date: 2026-12-20
branch: main
id: l-62f6d9a2
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/aux-node/src/minion_pages.ts
  - aux/packages/mission/static/welcome.mjs
---

decided: the desktop Always-allowed apps list (design 6.2 'in Setup' with Ask again) goes on each machine's Owner and AI page (mission/static/welcome.mjs L430-438 settings mode; served on the minion too, aux-node/src/minion_pages.ts L38-40), read by GET /mission/api/desktop/apps and edited only by POST .../forget, through one node-local module (new aux-node/src/desktop_apps_http.ts) mounted like nodeMemoryHttp: aux-node/src/missions.ts L922 (overlord) and minion_pages.ts L569-573 (minion); panes.ts registers the cu8 store. Build card cu8e, wave 7, after cu8 and cu9.
ruled out: the team page (mission/src/team/api.ts L10-32 members only; overlord-only per minion_pages.ts L616; no overlord->minion file path exists); chat-only edits (no place to see the list; a word path into consent); Isolation's two route copies (mission/src/welcome/api.ts L324 + mission/src/minionui/ui.ts L670) lost to the one-module pattern.
watch out: panes.ts and missions.ts are cu7->cu8->cu9 hotspots; no route may ADD an app (Always only from the chat ask); never list refused apps (Cheng Q4) or foreground yeses (Q8); the overlord POST gate was not traced (guess: canvas server gate).
