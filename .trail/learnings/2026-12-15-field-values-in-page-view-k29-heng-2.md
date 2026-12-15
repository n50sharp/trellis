---
title: Field values in page view (K29)
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_c9dea46d
id: l-6c158ae8
scope: repo
status: active
replaces: l-9e6d860a
src: agent
touches:
  - aux/packages/browser-ext/src/debugger_driver.ts
  - aux/packages/pane/src/driver/snapshot.ts
  - aux/packages/mission/src/learn/explore.ts
  - aux/packages/aux-node/src/learn_tool_access.ts
  - aux/packages/tools/src/pane.ts
  - aux/packages/mission/src/browserext/service.ts
---

Decided: In DebuggerTabDriver.snapshot (aux/packages/browser-ext/src/debugger_driver.ts) and collectSnapshot (aux/packages/pane/src/driver/snapshot.ts), read AX field text, normalize with compactText, and store BoundRef.value only when !sensitive and non-empty. In elementFlags (both snapshot.ts files), emit value "..." (clipped to VALUE_SHOW_MAX=60 with '…', redacted via redactSensitiveText, quotes escaped) in place of 'has value', keeping 'has value' only when node.value is undefined and node.hasValue is true. Updated exploreViewFromText and flagStates (aux/packages/mission/src/learn/explore.ts) and extPaneRefs (aux/packages/aux-node/src/learn_tool_access.ts) to parse ')' and ', ' and escaped quotes inside value "...", and removed the stale caveat in aux/packages/tools/src/pane.ts. Updated sensitiveRefs (aux/packages/mission/src/browserext/service.ts) to strip value "..." inside the trailing '(...)' flags group before running SENSITIVE.test and role matching, so non-sensitive fields holding keywords like 'password reset' or 'credit card fees' stay typable while real password fields and '(password)' flags stay forbidden. Ruled out: Did not bump browser-ext/static/manifest.json past 1.2.0 because k28 already matched CURRENT_EXT_VERSION in service.ts (D63 requires equality). Watch out: Any new snapshot line parser must match quoted strings inside the trailing '(...)' flags group rather than stopping at the first ')' or splitting on ','.
