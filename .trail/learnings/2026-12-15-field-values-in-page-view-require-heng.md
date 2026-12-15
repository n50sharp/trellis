---
title: Field values in page view require head-only sensitiveRefs check
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_c9dea46d
id: l-9e6d860a
scope: repo
status: active
replaces: l-7cf46791
src: agent
touches:
  - aux/packages/browser-ext/src/debugger_driver.ts
  - aux/packages/pane/src/driver/snapshot.ts
  - aux/packages/mission/src/learn/explore.ts
  - aux/packages/tools/src/pane.ts
  - aux/packages/mission/src/browserext/service.ts
  - aux/packages/aux-node/src/learn_tool_access.ts
  - aux/packages/mission/src/browserext/browserext.test.ts
---

Decided: In DebuggerTabDriver.snapshot (aux/packages/browser-ext/src/debugger_driver.ts) and collectSnapshot (aux/packages/pane/src/driver/snapshot.ts), read AX field text, normalize with compactText, and store BoundRef.value only when !sensitive and non-empty. In elementFlags (both snapshot.ts files), emit value "..." (clipped to VALUE_SHOW_MAX=60 with '…', redacted via redactSensitiveText, quotes escaped) in place of 'has value', keeping 'has value' only when node.value is undefined and node.hasValue is true. Updated exploreViewFromText and flagStates (aux/packages/mission/src/learn/explore.ts) to parse ')' and ', ' and '"' inside value "...", and removed the stale caveat in aux/packages/tools/src/pane.ts. Ruled out: Did not edit aux/packages/mission/src/browserext/service.ts or aux/packages/aux-node/src/learn_tool_access.ts because both are outside K29 owns:; did not bump browser-ext/static/manifest.json past 1.2.0 because k28 already matched CURRENT_EXT_VERSION in service.ts (D63 requires equality). Watch out: sensitiveRefs (aux/packages/mission/src/browserext/service.ts) tests SENSITIVE.test(line) on the whole snapshot line, so typing or displaying a keyword like 'password reset' or 'credit card fees' in a non-sensitive field's value "..." marks that ref sensitive in tab.sensitive and refuses subsequent type/select calls with E_FORBIDDEN. sensitiveRefs must strip the '(...)' flags group before running SENSITIVE.test (with a test in aux/packages/mission/src/browserext/browserext.test.ts). Also extPaneRefs in aux/packages/aux-node/src/learn_tool_access.ts still parses '(...)' with ([^)]*) and split(',').
