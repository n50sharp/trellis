---
title: Operation page has one canvas; old second slot dropped at the overlord mount
author: Heng
date: 2026-12-08
branch: sf/trellis-harness/t_e18c3da5
cost: { minutes: 1, tokens: 1613 }
id: l-7d6a95f4
scope: repo
status: active
replaces: l-e3db8184
src: agent
touches:
  - aux/packages/mission/static/operate.mjs
  - aux/packages/aux-node/src/wire_ui_overlord.ts
---

Decided (R180 item 6, Cheng 8 Dec 'Remove the second canvas'): the overlord Operation page (mission/static/operate.html/.mjs/.css) has ONE canvas, #canvas-main with #pane-picker-main, which lists every pane (all machines, labelled). Every 'second' slot path in operate.mjs is gone (shownKey/autoAgentKey/probeSeq/openAppHandles/learnHandles have only main). applyCanvasView keeps only v.slots.main; getCanvasContext sends second_canvas: null (assist/context.ts still accepts the field). Server: the one-canvas rule lives in aux-node/src/wire_ui_overlord.ts oneCanvasState(), a wrapper around createCanvasState: view() drops slots.second (an old canvas-state.json with a second slot loads fine), setSlot/addOwnerPane with slot 'second' throw status 400 (api.ts turns it into a 400 answer), onPaneCanvas always writes 'main'. This wrapper is a deliberate choice, NOT an ownership limit: mission/src/canvasstate/** (state.ts, api.ts) IS in this card's owns and state.ts was edited on this branch for owner_pick. Kept 'second' in SlotName and in slotRefs/clearSlot in state.ts on purpose, so the clean-up finder still clears a stale 'second' slot left in an old saved file; the wrapper keeps it out of every view and API. Moving the rule into canvasstate (drop 'second' from SlotName/view()) is a valid later clean-up if the stale-slot clearing moves with it. Watch out: the minion page (minion-operate.*) already had one canvas; its card-size 'second' id is the Assigned tasks panel, so card-size.mjs CARD_DEFS keeps 'second'. Watch out 2: ryzen-test.sh packs git archive HEAD, so uncommitted changes are NOT tested by the accept command - commit first. Watch out 3: mission's test script is node --test 'src/**/*.test.ts', so a static/*.test.mjs runs ONLY through a mission/src/ui/*.static.test.ts bridge; r180-owner-pick.test.mjs had none and silently never ran until r180-owner-pick.static.test.ts was added. Every new static test needs a bridge.
