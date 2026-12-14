---
title: K8 take_over and hand_back on add-on tabs
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_6bd682f1
id: l-1364d99c
scope: repo
status: active
replaces: l-36856308
src: agent
touches:
  - aux/packages/canvas/static/app.mjs
  - aux/packages/canvas/static/app.test.mjs
  - aux/packages/aux-node/src/panes.ts
---

Decided: add-on tabs use x-<tab>-<session> pane ids (service.ts isExtId / startsWith('x-')). In aux/packages/canvas/static/app.mjs, both sendInputBatch and sendLeaseOp (on take_over) check state.selectedPane.startsWith('x-') and show 'This is a tab of your own browser: use it directly; the agent is paused' instead of posting /input or showing only 'Lease updated: human'. In aux/packages/aux-node/src/panes.ts, live.lease routes through the ext-aware wrapper so overlord take_over/hand_back/pause/resume hit BrowserExtService instead of raw LivePaneController.applyLease (which returns E_NOT_FOUND). Ruled out: checking startsWith('ext-') in canvas app.mjs (dead branch because real add-on pane ids start with x-).
