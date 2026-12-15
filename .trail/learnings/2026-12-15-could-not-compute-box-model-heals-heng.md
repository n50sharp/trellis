---
title: Could not compute box model heals like a stale ref
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_3d10d2ac
cost: { minutes: 4, tokens: 68817 }
id: l-dc6e624c
scope: repo
status: active
src: agent
touches:
  - aux/packages/browser-ext/src/box_model_heal.test.ts
  - aux/packages/browser-ext/src/debugger_driver.ts
  - aux/packages/browser-ext/static/manifest.json
---

Decided: in DebuggerTabDriver.getElementCenter (aux/packages/browser-ext/src/debugger_driver.ts) a DOM.getBoxModel rejection matching NO_BOX_RE ('Could not compute box model') and the old 'content missing' case both throw NoBoxError (code stale_ref, plain text naming the ref the agent used). acquire() already heals stale_ref once (one fresh snapshot, unique role+name); it now remembers a NoBoxError from either try and throws that at the end instead of the 'is stale ... Pick a ref' text, so a hidden or redrawn node ends with a plain next step, never raw CDP JSON or E_INTERNAL. Ruled out: widening STALE_NODE_RE (would change every CDP call via send()) and a second heal loop. The heal's new ref differs from the old one (e1 -> e2), the plain text names the OLD ref. Watch out: the click-by-visible-text path has no heal, it only gets the plain text. Why the node had no box on effibit01 is still unproven (needs a CDP probe). Add-on version bumped to 1.2.0: the owner must reload the add-on. Shipped advice check: git grep for re-snapshot / box model / retry the click outside tests and docs finds nothing shipped, so no advice text changed. Not done: pane/src/driver/actions.ts (out of scope).
