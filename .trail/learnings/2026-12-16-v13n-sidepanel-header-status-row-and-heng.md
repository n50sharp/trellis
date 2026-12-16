---
title: v13n sidepanel header status row and Learn view
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_a178f03d
id: l-bc1f1ba8
scope: repo
status: active
src: agent
touches:
  - aux/packages/browser-ext/static/sidepanel.html
  - aux/packages/browser-ext/src/learn_view.ts
  - core/internal/fleetd/canvas.go
---

Decided: Replaced stacked Node connection and Attached tabs cards in aux/packages/browser-ext/static/sidepanel.html, sidepanel.css, and src/sidepanel.ts with a 42px sticky header (.sp-header with Chat | Learn switch, #nav-learn-dot recording indicator, #new-chat-btn, #menu-btn) and a 28px status row (#status-row) toggling #status-drawer. classifyConnection() in sidepanel.ts auto-folds the drawer on connected and auto-opens it with plain-word reasons on disconnected or reconnecting. Extracted Learn into aux/packages/browser-ext/src/learn_view.ts (createLearnView, fetchLearnedSkills, runLearnedSkill, isSkillStopped, formatSkillSubline) as sibling #learn-section with #learn-back-btn, reusing createSidepanelReviews (chat-cards.mjs) for Keep/Drop in #learn-review-slot. Ruled out: rewriting unowned test/*.test.ts or removing #watch-learn-btn static text / .sp-title / #learn-approvals, because test/r84.test.ts and test/sidepanel.test.ts grep them and sidepanel_status.test.ts asserts #chat-status follows #chat-log. Watch out for: sidepanel_api_flow.test.ts and sidepanel_status.test.ts stub minimal DOM nodes lacking setAttribute/classList/dataset/style/focus, so optional-chain them. Not done (outside owns): aux-node/src/minion_pages.ts isBrowserExtAllowedPath and core/internal/fleetd/canvas.go only allow /mission/api/browser/ and /mission/api/assist* for chrome-extension:// origins, so /mission/api/learn/skills returns 403 live until a separate card allows it; fetchLearnedSkills degrades gracefully to [] on non-OK.
