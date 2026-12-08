---
title: Operation page has one canvas; old second slot dropped at the overlord mount
author: Heng
date: 2026-12-08
branch: sf/trellis-harness/t_e18c3da5
cost: { minutes: 13, tokens: 121065 }
id: l-e3db8184
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/operate.html
  - aux/packages/mission/static/operate.mjs
---

Decided (R180 item 6, Cheng 8 Dec 'Remove the second canvas'): the overlord Operation page (mission/static/operate.html/.mjs/.css) has ONE canvas, #canvas-main with #pane-picker-main, which lists every pane (all machines, labelled). Every 'second' slot path in operate.mjs is gone (shownKey/autoAgentKey/probeSeq/openAppHandles/learnHandles have only main; a new agent pane goes on the canvas when it is empty or shows the same app, else it is only listed in the picker - the server's agentUsesPane moves the canvas to the pane the agent acts in). applyCanvasView keeps only v.slots.main; getCanvasContext sends second_canvas: null (assist/context.ts still accepts the field). Server: mission/src/canvasstate/state.ts and api.ts were NOT in this card's owns, so the one-canvas rule lives in aux-node/src/wire_ui_overlord.ts oneCanvasState(): view() drops slots.second (an old canvas-state.json with a second slot loads fine), setSlot/addOwnerPane with slot 'second' throw status 400 (api.ts turns it into a 400 answer), onPaneCanvas always writes 'main'. Tried and ruled out: deleting 'second' from SlotName in state.ts (not owned; also cleanup_hook still needs slotRefs/clearSlot to clear a stale second slot). Watch out: the minion page (minion-operate.*) already had one canvas; its card-size 'second' id is the Assigned tasks panel, renamed in minion-operate.mjs, so card-size.mjs CARD_DEFS keeps 'second'. Watch out 2: ryzen-test.sh packs git archive HEAD, so uncommitted changes are NOT tested by the accept command - commit first. Mission static .mjs tests run only through mission/src/ui/*.static.test.ts bridges; a new static test needs a bridge file.
