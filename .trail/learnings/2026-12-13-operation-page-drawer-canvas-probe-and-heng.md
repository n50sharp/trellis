---
title: "Operation page drawer, canvas probe and sample fetch; no HTMLCollection patch"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_3784e946
cost: { minutes: 1, tokens: 2664 }
id: l-3109b094
scope: repo
status: active
replaces: l-3203ea35
src: agent
touches:
  - aux/packages/mission/static/operate-drawer.mjs
---

## Decided
- #kanban and #ops-tabs live in #ops-drawer (opened by #drawer-toggle-btn, closed by #drawer-close-btn and Escape), so
  operate.html/css match the 4-operation.html mockup; since v1.2.0 N32 the drawer is createDrawerController in
  aux/packages/mission/static/operate-drawer.mjs.
- The canvas probes a pane's /canvas/ address before it sets the iframe src (show() in operate-panes.mjs), so a failing or
  sample pane shows only EMPTY_PANE_TEXT instead of a broken frame.
- makeSampleFetch() in operate.mjs answers the page's parts in sample mode, so it shows only #sample-tag and no stack of
  HTTP 404 banners.
- operate.mjs no longer patches HTMLCollection.prototype.some (ensureHtmlCollectionSome is deleted): it existed only for
  tabs-approvals.mjs calling children.some(), and that module was deleted; no product module calls children.some now.

## Watch out
- A module that needs an array method on element children must spread them ([...el.children].some(...)): the page adds
  nothing to HTMLCollection any more, while the test FakeElement's children is a plain array and hides the difference.
