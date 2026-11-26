---
title: "Embedded canvas must show the pane it was asked for, listed or not"
author: Heng
date: 2026-11-26
branch: openapp-pane-pick
id: l-2748a172
scope: repo
status: active
src: agent
touches:
  - "aux/packages/canvas/static/lib/embed.mjs#chooseEmbedPane"
  - "aux/packages/canvas/static/app.mjs#refreshPanes"
---

Owner 'Open app' always showed the demo orders console: the operate page embeds /canvas/?pane=<node>%00<pane>&embed=1, but canvas /api/panes (PaneOverlayCache) only lists panes that already published a live frame or overlay item. A pane the owner just opened has published nothing (frames start only on a watch, and the watch starts only after the canvas picks the pane), so refreshPanes fell back to panes[0], an older pane. Decided: chooseEmbedPane (static/lib/embed.mjs) returns the named pane even when unlisted, and app.mjs streams it; streaming it is what makes it appear in /api/panes. Ruled out: the minion (it opened each address on a fresh browser pane; a test server saw each request) and egress. Watch out: never fall back to panes[0] when the URL names a pane; tested in static-page.test.ts (unlisted embed) and embed.test.mjs.
