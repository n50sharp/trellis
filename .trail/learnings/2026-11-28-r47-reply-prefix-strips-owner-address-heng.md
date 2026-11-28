---
title: R47 reply prefix strips owner address
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_cdf0d772
id: l-439ea46f
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/default_rules.test.ts
  - aux/packages/agent-runtime/src/default_rules.ts
  - aux/packages/aux-node/src/wire_ui_minion.test.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/mission/src/assist/assist.test.ts
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/browser-ext/src/sidepanel.ts
---

Decided: updated rule 4 in aux/packages/agent-runtime/src/default_rules.ts (DEFAULT_RULES_TEXT) to forbid addressing the owner by name at the start while keeping the 'Start every reply with your name: "{{name}}: "' prefix for existing tests. Extended applyNamePrefix(text, name, ownerNames) to loop-strip any leading '<Name>:' and any leading owner address ('ngom', 'cheng', plus normalized ownerNames without 'human:' and with email local-part, followed by ':' or ',') before prepending '<Name>: ' once. Wired input.by in aux/packages/mission/src/assist/assist.ts and optional ownerNames in aux/packages/aux-node/src/wire_ui_minion.ts (createMinionChat). Ruled out: touching aux/packages/browser-ext/src/sidepanel.ts, because it only renders messages returned by /mission/api/assist (assist.ts) and has no agentName. Watch out: existing owner rules.md files on disk are never overwritten by ensureRulesFile, so code-side stripping in applyNamePrefix is what enforces R47 on existing installs.
