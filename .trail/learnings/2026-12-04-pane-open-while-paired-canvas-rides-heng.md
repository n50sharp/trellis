---
title: "pane_open while paired: canvas rides as stamp.in_canvas, and an address-started open is not nothing-opened"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_8af3a9f7
cost: { minutes: 2, tokens: 59980 }
id: l-46b96fae
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/panes.ts
---

Decided: in browser_ext.ts the panes proxy treats an open as the agent's plain 'open this page' also when it carries stamp:{in_canvas} only (plainStamp), because aux/packages/aux-node/src/panes.ts pane.open turns the tool's canvas main|canvas2 into stamp.in_canvas main|second before calling the controller; askedCanvas() reads either form and puts the new Edge tab in that slot. Ruled out: adding 'stamp' to PLAIN_OPEN_FIELDS unconditionally (a mission/desktop stamp with source etc. must still go to the Trellis pane controller). notOpenedText returns OPEN_TAB_ADDRESS_NOT_CONNECTED as is when Edge was started on the address (D67) but the add-on never connected: the page is open, Kheira just cannot use it, so saying 'nothing was opened' would be false. Watch out: tests must send the RPC shape (stamp.in_canvas), not the tool shape, or the canvas path looks fine while the real route silently opens a hidden Trellis pane; see browser_ext_d104.test.ts.
