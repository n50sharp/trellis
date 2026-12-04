---
title: "D79b: sidepanel epoch-ms deadline and scroll-preserving poll"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_5b0d3660
id: l-41bcb23f
scope: repo
status: active
src: agent
touches:
  - aux/packages/browser-ext/src/sidepanel.ts
  - aux/packages/browser-ext/src/sidepanel_d79.test.ts
---

Decided: in aux/packages/browser-ext/src/sidepanel.ts, withApprovalDeadlines now converts numeric epoch-ms approval.deadline values to ISO strings via new Date(deadline).toISOString() while keeping ISO strings intact, so sidepanel_api.ts approvalNote parses both. In applyPoll, replaced the unconditional hasPending re-render trigger with comparing JSON.stringify(buildChatItems(...)) against lastRenderedKey so unchanged 1.5s polls while an approval waits do not re-render, while a poll crossing the deadline still re-renders once to show the timeout note. In renderChat, added isNearBottom(chatLog) (24px threshold) and lastRenderedMsgIds tracking so scrollTop jumps to scrollHeight only when the owner was already at the bottom or a new msg_id arrived, and otherwise restores prevScrollTop after clearing chatLog. Ruled out: dropping the key check in applyPoll, which would prevent the timeout note from appearing when a pending approval expires without a state change. Watch out for: stub DOM elements in unit tests lacking clientHeight; isNearBottom treats non-number or sh <= ch as at-bottom.
