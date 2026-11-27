---
title: "Agent Chat prompt: snapshot first, no promises, session-backed memory"
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_9ca17e04
id: l-bccf63fa
scope: repo
status: active
replaces: l-c2538785
src: agent
touches:
  - "aux/packages/mission/src/assist/assist.ts#assistPrompt"
  - aux/packages/mission/src/assist/assist.test.ts
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/browser-ext/src/sidepanel.ts
  - aux/packages/browser-ext/src/sidepanel_api.ts
---

Supersedes 2026-11-26-agent-chat-prompt-snapshot-first-no-heng.md (l-c2538785). PANE_HELP still requires snapshot first for any question about the screen, acting only with a ref from a snapshot, re-reading after acting, never promising without pane_act in the same answer, and never saying you cannot; the Done lines still report a snapshot without its page dump, and assist-panel.mjs still keeps a just-decided order row approved when a poll reads it pending. However, assistPrompt in aux/packages/mission/src/assist/assist.ts no longer relies on pasting the last 6 chat turns cut to 500 chars: overlordRunTurn in aux/packages/aux-node/src/wire_turns.ts now passes session_id and profile (overlord-assist) so chat.send reuses the ledger-backed session in agent-runtime, and assistPrompt omits the 6x500-char Conversation-so-far paste by default (kept only under sessionFallback:true). In aux/packages/browser-ext/src/sidepanel.ts and sidepanel_api.ts, pollAssistMission polls fetchAssistView without mission_id so handleAssist returns the selected mission instead of null, fetching per-mission session history only on mission change.
