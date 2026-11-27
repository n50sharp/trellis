---
title: "Browser extension node side: tabs are panes via a wrapper, not the controller"
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_67ea0d28
cost: { minutes: 23, tokens: 317409 }
id: l-a566341c
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/panes.ts
  - aux/packages/canvas/src/server/stream.ts
  - aux/packages/canvas/src/server/types.ts
  - aux/packages/mission/src/web/routes.ts
  - aux/packages/aux-node/src/minion_pages.ts
  - aux/packages/pane/src/live/overlay.ts
  - aux/packages/mission/src/assist/context.ts
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/canvas/src/server/cache.ts
  - aux/packages/mission/static/operate.html
---

Decided: the owner's attached Chrome tabs live in mission/src/browserext (BrowserExtService: ticket 30 s single use, pair, one WebSocket session per pairing that ends on disconnect, hand-rolled RFC 6455 in ws.ts because no ws dependency exists). aux-node/src/browser_ext.ts merges them into the pane tools by wrapping the controller in a Proxy (list adds ext panes, snapshot/act/yieldLease route ids x-<tab>-<session> to the session, everything else is forwarded), and panes.ts hands that wrapper to startPaneSocket and to PanesHandle.controller, so Agent Chat's local pane router and the minion pane_op path get ext panes for free. Each act appends one pane_action (ledger.append) AFTER the extension answers (result ok|failed|denied) and publishes an overlay action; nav overlay gives the canvas the title, a new pane_closed overlay item makes canvas cache.ts drop the pane. Frames go through the existing SerialPublisher as live.frame (source cdp), node caps 2 per second. Sensitive refs (password, card, otp) are detected from snapshot text and refs metadata and refused before anything reaches the extension (E_FORBIDDEN). Prototype: no approval gate. Ruled out: touching PaneController (CDP-only, owns leases), a ledger-first write (nothing irreversible is gated in this prototype). Watch out: pane socket error codes were forced to E_* so the contract codes stale_ref, approval_denied, timeout, detached are allow-listed in panes.ts EXT_PANE_CODES; with no CDP the pane socket now still starts (ext-only) and pane_open answers E_UNAVAILABLE; canvas server got mountUpgrade and the minion page server routes /mission/api/browser/pair before its Origin check (the extension origin is not the page origin). Agent Chat: AssistScreen gained browser and assist deps browserTabs; tabs are listed as node overlord pane x-... so isSelf routes them to the local wrapper. Main.ts startup tests in aux-node (READY, exit code 3) time out when the host load is above 20, not because of this change. The extension zip link /get/trellis-browser-ext.zip and front-door auth for /mission/api/browser/pair and the WS upgrade belong to the core and the other extension card.
