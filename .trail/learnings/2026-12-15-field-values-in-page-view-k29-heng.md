---
title: Field values in page view (K29)
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_c9dea46d
id: l-7cf46791
scope: repo
status: active
src: agent
touches:
  - aux/packages/browser-ext/src/snapshot.ts
  - aux/packages/browser-ext/src/debugger_driver.ts
  - aux/packages/pane/src/driver/snapshot.ts
  - aux/packages/mission/src/learn/explore.ts
  - aux/packages/tools/src/pane.ts
---

Decided: In DebuggerTabDriver.snapshot (browser-ext/src/debugger_driver.ts) and collectSnapshot (pane/src/driver/snapshot.ts), read AX field text from node.value?.value ?? axProp(node, 'value') and axString(node.value), normalize with compactText, and store BoundRef.value only when !sensitive and non-empty. In elementFlags (both snapshot.ts files), emit value "..." (clipped to VALUE_SHOW_MAX=60 with '…', redacted via redactSensitiveText, quotes escaped) in place of 'has value', keeping 'has value' only when node.value is undefined and node.hasValue is true (preserving snapshot_pressed.test.ts). Updated exploreViewFromText and flagStates (mission/src/learn/explore.ts) to tolerate ')' and ', ' and escaped quotes inside value "...". Removed the stale parenthetical caveat in tools/src/pane.ts. Ruled out: Did not bump browser-ext/static/manifest.json past 1.2.0 because k28 already set it to 1.2.0 matching CURRENT_EXT_VERSION in mission/src/browserext/service.ts (D63 requires equality). Checked page_view.ts refOf (unaffected) and browserext/service.ts sensitiveRefs (unchanged outside owns:; unaffected for sensitive fields and normal values, though typing a keyword like 'password' into a non-sensitive field would match SENSITIVE.test(line)). Watch out: compact AX values before setting hasValue so whitespace-only values never emit '(has value)'; pane sensitive.ts outputs [REDACTED_TOKEN]/[REDACTED_SECRET] while browser-ext sensitive.ts outputs [REDACTED].
