---
title: "pane_act: a click whose step is in actions runs as a batch (K41)"
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_520f2e53
cost: { minutes: 1, tokens: 56116 }
id: l-e457aecb
scope: repo
status: active
src: agent
touches:
  - aux/packages/tools/src/pane.test.ts
  - aux/packages/tools/src/pane.ts
---

Decided: in paneAct.run (aux/packages/tools/src/pane.ts) a step kind (click, type, key, scroll, navigate, select, wait) whose top level has none of STEP_TARGETS (ref, text, key, value, url, x, y) and a non-empty actions[] is sent to the pane host as {kind: batch, actions}; op, args and label are dropped (they were not a read). On effibit01 the model sent pane_act {kind:click, op:<skill name>, actions:[{click ref}]} 39 times and the add-on failed each as an empty 'Missing or invalid ref:'. A click with no ref, text, x/y and no actions now throws E_BAD_REQUEST 'click needs a ref (from the last page read) or text' before the host is called. Ruled out: changing the schema or the add-on driver (out of scope), failing type/key/scroll with no target (a type into the focused field, a bare key or scroll is valid), treating a click at x/y as target-less (canvas menus use it). Watch out: x and y count as a target on purpose, the card listed only ref/text/key/value/url; kind read with op and kind batch are untouched; the rewrite is by kind, so a new step kind must be added to STEP_KINDS to get it. Not done: nothing else in K41.
