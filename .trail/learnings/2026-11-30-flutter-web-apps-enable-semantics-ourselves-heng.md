---
title: "Flutter web apps: enable semantics ourselves, then snapshot"
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_d86e0633
cost: { minutes: 20, tokens: 127614 }
id: l-d4236709
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/driver/flutter.ts
---

Decided: captureSnapshot (pane) and DebuggerTabDriver.snapshot (ext) call ensureFlutterSemantics before Accessibility.getFullAXTree. It probes (Runtime.evaluate) for flt-semantics-placeholder / flt-glass-pane / flt-scene-host; on a Flutter page with no flt-semantics nodes it tries 1) focus + synthetic click event on the placeholder, 2) a real Input.dispatchMouseEvent at the placeholder box (style temporarily moved to 0,0 24x24 because Flutter parks it at -1,-1 where a press never lands), 3) focus + Enter, each verified by polling for flt-semantics and waiting until the count stops growing. Real check on https://earth.google.com/web/ in headless Chrome (swiftshader, ~30 s to load): attempt 1 (synthetic click) enabled it, ~5-7 s; the AX tree then had names like 'Tilt the view to 3D', 'Zoom in', 'Show Street View' (roles button/switch). Ruled out: relying on the agent clicking the 'Enable accessibility' button by coordinates (that is what failed for effibit01; the box is 1px off-viewport). Watch out: pane/src/driver/flutter.ts and the copy at the end of browser-ext/src/snapshot.ts are two copies of the same logic (ext has no dependency on pane); change both. Earth sometimes shows a modal promo (alertdialog 'See plans'/'Close'); behind it Flutter hides the toolbar from the semantics tree, so close it and re-snapshot. A failed enable is retried at most 2 snapshots per sender (WeakMap in ensureFlutterSemantics), so a broken app does not add ~4 s to every snapshot. Prompts: CANVAS_APP_RULE (mission/src/runner/canvas_rule.ts) is in the runner turn text and assist PANE_HELP rule 9: screenshot + vision before a canvas click, screenshot after, never judge by URL/snapshot alone.
