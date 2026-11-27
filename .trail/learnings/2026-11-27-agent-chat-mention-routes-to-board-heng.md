---
title: "Agent Chat @ mention routes to board chat"
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_1d2384f4
cost: { minutes: 2, tokens: 53130 }
id: l-ca200100
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/assist-panel.mjs
---

Decided: in assist-panel.mjs, typing @ opens a listbox of kanban minions (GET /<mission>/kanban, cached 10s in loadMinions); submitPrompt sends '@<id> text' for a known minion to POST /<mission>/chat {to:'minion:<id>'} (sendToAgent) instead of /assist; unknown @name or no mission falls through to /assist. Idle minions stay listed (marked idle) so the backend 409 E_CONFLICT text shows in errorLine. Watch out: submitPrompt must not await before the thinking line is drawn for plain text, so agentTarget (which may fetch) only runs when text starts with '@' and a mission is set; the send-flow test depends on that synchronous draw.
