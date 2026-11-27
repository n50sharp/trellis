---
title: Agent Chat keeps one continuing session per screen and mission
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_9ca17e04
id: l-d2f91e1a
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_turns.test.ts
  - aux/packages/aux-node/src/wire_turns.ts
  - aux/packages/browser-ext/src/sidepanel.ts
  - aux/packages/browser-ext/src/sidepanel_api.ts
  - aux/packages/browser-ext/test/sidepanel.test.ts
  - aux/packages/mission/src/assist/api.test.ts
  - aux/packages/mission/src/assist/api.ts
  - aux/packages/mission/src/assist/assist.test.ts
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/mission/static/assist-panel.mjs
---

overlordRunTurn in aux/packages/aux-node/src/wire_turns.ts now extracts session_id and profile (overlord-assist for assist:<sid> requests from wire_ui_overlord.ts) and passes { session_id } to turns.turn, so chat.send reuses the ledger-backed session in agent-runtime instead of generating a new UUID per turn. In aux/packages/mission/src/assist/assist.ts and api.ts, removed the 6x500-char Conversation-so-far prompt paste by default (kept only under sessionFallback:true), added server-persisted active session tracking per screen+mission in assist-sessions.json, and added POST /mission/api/assist/new plus optional session_id on GET/POST. assist-panel.mjs (which forbids localStorage via static lint in assist-panel.test.mjs) and browser-ext/src/sidepanel.ts + sidepanel_api.ts now expose a New chat button and isolate/reload sessions per screen and mission.
