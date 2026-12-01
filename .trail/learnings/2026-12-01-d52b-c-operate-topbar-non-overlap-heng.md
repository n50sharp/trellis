---
title: D52b+c operate topbar non-overlap and stale-pane strip
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_6f25f048
id: l-d20a351f
scope: repo
status: active
src: agent
---

Decided: (1) Set .topbar-brand to flex: 0 0 auto and .topbar #mission-picker to flex: 0 1 240px; max-width: 260px so long mission objectives truncate inside the select instead of shrinking .topbar-brand and pushing #mission-state ('judging') into .picker-label ('Mission') at 1440x900; (2) at @media (max-width: 600px), hide #drawer-toggle-btn and show #menu-drawer-btn inside #operate-menu (syncing #menu-approvals-badge in refreshApprovalsBadge) so 'Plan & approvals' moves into the menu rather than colliding with #menu-toggle-btn at 390x844; (3) place #stale-panes-main directly after .panel-header.canvas-bar in operate.html and update ensureStaleWrap() in operate.mjs to target #stale-panes-main / #canvas-main instead of appending to el.panePickerMain.parentNode (.canvas-controls). Ruled out: shrinking button text on mobile. Watch out: FakeElement in fakedom.ts lacks insertBefore and contains, so guard insertBefore with typeof check and use querySelector in tests; also filterPanelPanes strips source/mission_id when copying /api/panes, so headless tests must serve /api/panes empty and return mission panes from /mission/api/minion-panes or canvas-state.
