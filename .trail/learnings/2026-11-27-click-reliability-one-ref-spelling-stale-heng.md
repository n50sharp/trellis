---
title: "Click reliability: one ref spelling, stale-ref heal, click by text"
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_855551ba
cost: { minutes: 14, tokens: 288299 }
id: l-d83753bf
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/driver/click_reliability.test.ts
  - aux/packages/browser-ext/test/click_reliability.test.ts
  - aux/packages/browser-ext/src/debugger_driver.ts
  - aux/packages/browser-ext/src/snapshot.ts
  - aux/packages/browser-ext/src/protocol.ts
  - aux/packages/pane/src/driver/snapshot.ts
  - aux/packages/pane/src/driver/actions.ts
  - aux/packages/mission/src/browserext/service.ts
  - aux/packages/browser-ext/test/driver.test.ts
  - aux/packages/pane/src/controller/act.ts
---

Decided: refs are canonical e<N> everywhere (extension snapshot.ts used @e<N>, pane used e<N>); normalizeRef (pane/driver/snapshot.ts, browser-ext/src/snapshot.ts, mission service normRef) accepts e29, @e29, [e29], [@e29] on input. Stale refs heal in PaneDriver.resolveTarget (pane) and DebuggerTabDriver.acquire (extension): fresh snapshot, then exactly one element with the same role+name (nearest heading breaks ties), else stale_ref carrying a snapshot excerpt. The pane RefStore remembers every ref's binding (lookupBound) because invalidatePane drops documents; the extension RefStore now never reuses ref numbers per tab, so an old ref cannot silently name another element. Click by text = exact, then case-insensitive equal, then contains; ambiguous -> ambiguous_target, none -> target_not_found (new PANE_ERROR_CODES). Pointer-only elements come from DOMSnapshot.captureSnapshot (cursor:pointer outermost only, isClickable, onclick, tabindex), role clickable, cap 40, best effort. PaneController.stepRun calls driver.resolveTarget before its own ref pre-check and passes targetResolved:true to driver.act. Sensitive fields are never matched by text, never healed, and x/y clicks in the extension probe DOM.getNodeForLocation and refuse a sensitive node. Ruled out: heal inside resolveBoxForRef only (the controller pre-check returned stale_ref first). Watch out: the old e2e008 S03 tests asserted stale_ref after navigation; they now expect a heal when the same role+name exists, and stale_ref only when it does not. Blind x/y clicks in the pane still go through the approval gate (existing safety rule).
