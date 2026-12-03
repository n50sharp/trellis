---
title: "Explore guard refuses only the agent's pane_open, by owner stamp"
author: Heng
date: 2026-12-03
branch: sf/trellis-harness/t_e1ea8a8f
cost: { minutes: 4, tokens: 73296 }
id: l-4a516c1c
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/browser_ext.ts
  - aux/packages/mission/src/learn/app_name.ts
  - aux/packages/aux-node/src/wire_learn.ts
---

Decided: in aux-node/src/wire_learn.ts the guardedOpen patch on ctl.open now lets through any open whose params.stamp.source is owner_open_app (minion Open app in mission/src/openapp/minion.ts, wire_ui_minion.ts, overlord open_app) and refuses only the stamp-less open of the exploring agent (tools/src/pane.ts pane_open never sends a stamp). Tried and ruled out: telling them apart by agent id (the owner's Open app uses the node's default agent id, same as the exploring agent's pane row). Also dropped the global setPaneOpenGuard(openRefusal) registration, because browser_ext.ts assertPaneOpenAllowed sees only the agent id, so it refused the owner's open too. Watch out: that leaves an agent's pane_open with real_browser:true (opens an add-on tab, never reaches ctl.open) unguarded while exploring; closing that needs browser_ext.ts to pass the request to the guard (not owned by this card). Naming: the add-on tab view in createLearnWiring (panes.view for ext ids) takes the page title from the snapshot 'Page:' line when the tab title is address-like (looksLikeAddress), so appDisplayName files the skill under God's Eye View, not 127.0.0.1:42003.
