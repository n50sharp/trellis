---
title: "D27+R54: Agent Chat never falls back to overlord terminal; New chat posts agent+model confirmation"
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_0656d594
id: l-78ca8c84
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/agent_profiles.test.ts
  - aux/packages/aux-node/src/agent_profiles.ts
  - aux/packages/aux-node/src/skills_home.test.ts
  - aux/packages/aux-node/src/skills_home.ts
  - aux/packages/aux-node/src/wire_turns.test.ts
  - aux/packages/aux-node/src/wire_turns.ts
  - aux/packages/mission/src/assist/api.test.ts
  - aux/packages/mission/src/assist/api.ts
  - aux/packages/mission/src/assist/assist.test.ts
  - aux/packages/mission/src/assist/assist.ts
---

D27: In aux-node/src/wire_turns.ts overlordRunTurn, assist turns (assist:* or profile overlord-assist) never fall back to the main overlord agent when overlord-assist is missing from listAgents() or throws E_NOT_FOUND; instead it warns once and returns a JSON reply saying the chat helper is not ready. In agent_profiles.ts (ASSIST_FORBIDDEN) and skills_home.ts (upgradeOldToolsets), assist profiles also strip and never receive files, terminal, code_exec, delegate, or restart. R54: In mission/src/assist/assist.ts (newChatInfo) and api.ts (POST /mission/api/assist/new), starting a new chat reads the real agent name (welcome.json) and model (overlord-assist.toml, overlord.toml, or welcome.json; else 'model not set') plus os.hostname(), persists one confirmation message in the new session's history so all shared screens see it, and assist-panel.mjs renders it immediately.
