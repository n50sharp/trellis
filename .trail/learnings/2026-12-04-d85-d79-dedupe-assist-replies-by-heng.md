---
title: "D85 D79: dedupe assist replies by id and question, read approval deadline"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_ae91981d
id: l-887e38e1
scope: repo
status: active
src: agent
touches:
  - aux/packages/browser-ext/src/sidepanel.ts
  - aux/packages/mission/src/minionui/ui.ts
  - aux/packages/mission/static/assist-panel.mjs
---

Decided: (1) In aux/packages/mission/src/minionui/ui.ts POST /mission/api/assist, look up the matching agent row in deps.chat.history() after ask() returns so the POST response returns the history row's msg_id (c<n>-<time>) instead of a synthetic m-<time>. (2) In aux/packages/mission/static/assist-panel.mjs, dedupe agent replies by msg_id first and then by text within the same owner question turn (findAgentReplyForQuestion) in both applyAssistPoll and send(), and adopt m.at when matching an optimistic local-* owner message in applyAssistPoll so clock skew never sorts the polled agent reply before its question. (3) In aux/packages/browser-ext/src/sidepanel.ts, normalize approval.deadline into approval.expires_at via withApprovalDeadlines before buildChatItems so approvalNote shows 'This request ran out of time' when past deadline, and re-render on poll while a pending approval is on screen. Ruled out: editing aux-node/src/wire_ui_minion.ts or browser-ext/src/sidepanel_api.ts (outside owns). Watch out: optimistic local-* owner timestamps from Date.now() can be later than server timestamps, which caused messages.sort to reorder the polled reply before its question until mine.at = m.at was added.
