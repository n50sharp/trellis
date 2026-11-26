---
title: "Agent Chat shows a waiting mission step by itself, minion steps via the order card"
author: Heng
date: 2026-11-26
branch: acloop
id: l-eca51f5d
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/static/assist-panel.mjs#mountAssist"
  - aux/packages/mission/static/assist-panel.test.mjs
  - aux/packages/mission/static/operate.mjs
---

Live check on 0.9.12-ui: an Operator-mode mission step waited 120 s and expired while the owner watched the Operation page, because assist-panel.mjs only polled while the owner had sent a message or a pending approval was already drawn, and the overlord pane controller never announces a minion pane action to the overlord chat (the notice forward in wire_ui_overlord.ts covers only Agent Chat pane ops). Decided: operate.mjs passes idlePollMs 3000, so the panel keeps asking the assist history while a mission is selected, and on screen operate it also reads GET /mission/api/<mission>/chat and draws the pending rows of the order card (msg_id order:...) as chat approvals (msg_id ord-<request_id>, node = the minion, decided through /canvas/approvals/<id> like the drawer; a request id the chat already lists is not drawn twice; a sha256 what is replaced by plain words). Ruled out: forwarding every minion approval notice over terminal.out (needs a Go/fleet change and a new kind). Watch out: without idlePollMs (other pages) the panel still polls only while waiting or pending.
