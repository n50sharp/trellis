---
title: Minion page New chat resets a real session
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_9ca17e04
id: l-c1f40f85
scope: repo
status: active
replaces: l-93b9bce3
src: agent
---

Decided: createMinionChat (aux-node/src/wire_ui_minion.ts) keeps one session id ('minion-page', then 'minion-page-<n>-<t>' after reset()) and mission/src/minionui/ui.ts serves POST /mission/api/assist/new -> {session_id}; it answers 404 only when the chat has no reset, and assist-panel.mjs then hides New chat. Watch out: the minion page and a browser side panel on a minion node share this one chat, so New chat there resets both.
