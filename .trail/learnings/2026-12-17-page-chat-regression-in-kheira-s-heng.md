---
title: "Page-chat regression in Kheira's own browser: the chat has no tab binding, and a pane's title is not the page's title"
author: Heng
date: 2026-12-17
branch: sf/trellis-harness/t_708b8f9e
cost: { minutes: 15, tokens: 197006 }
id: l-99ae8a9d
scope: repo
status: active
src: agent
touches:
  - docs/100-v132a-osiris-inner-pane.md
  - scripts/regress-page-chat/README.md
  - scripts/regress-page-chat/inner_pane.py
  - scripts/regress-page-chat/run.sh
  - scripts/regress-page-chat/test_inner.sh
  - aux/packages/tools/src/pane.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/pane/src/controller/pane.ts
  - scripts/regress-page-chat/driver.py
  - scripts/regress-page-chat/remote.sh
---

## Decided
- The regression opens OSIRIS with open-app real_browser:false and changes nothing in aux. A page-chat turn is bound to no tab: the model picks from pane_list (aux/packages/tools/src/pane.ts:385) and guessPane falls back to the agent's only open pane (pane.ts:183). The 'Attached page:' note needs screen:"browser" from the add-on and keeps add-on tabs only (aux/packages/aux-node/src/wire_ui_minion.ts:563, :467), so no body field can point a turn at an inner pane.
- So 'never act on the owner's tab' is a precondition: scripts/regress-page-chat/inner_pane.py check refuses every request while an OSIRIS browser_ext tab is attached, and run.sh --inner stops beside one.

## Tried and ruled out
- Waiting for the pane row's title to say OSIRIS: the title is the open stamp's title or the hostname (aux/packages/pane/src/controller/pane.ts:453), here 'localhost'. cmd_wait uses the row's url + nav_error and a GET from the node through remote.sh.
- A pane_id through driver.py: nothing on the node reads it.

## Watch out
- Not proved: a full inner run against a real Kheira (real open-app, 12 turns, close-app). Only the node-side probe ran for real (Ryzen, stand-in page on :3000); Ryzen had no minion page server.
- Not a lock: with the add-on paired, a model that calls pane_open without real_browser:false opens a tab in the owner's Edge. A hard guarantee needs an aux change.
- Ctrl-C closes the pane but does not stop the turn already running on the node; driver.py is unchanged.
- test_inner.sh pins analyse.py, requests.tsv and the README criteria section by sha256. A card that changes them on purpose must update those hashes and the embedded golden result.
