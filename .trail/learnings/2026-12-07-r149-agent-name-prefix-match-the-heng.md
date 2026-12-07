---
title: "R149 agent name prefix: match the saved name loosely, never trust the model's copy"
author: Heng
date: 2026-12-07
branch: v1012-r149
id: l-8cc703e6
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/default_rules.ts
---

decided: applyNamePrefix (aux/packages/agent-runtime/src/default_rules.ts) now drops a leading '<token>:' via stripAgentName when it equals the name after lowercasing and collapsing doubled letters. ruled out: any v1.0.12 code regression - no commit since cbdc7e75 touched applyNamePrefix, assist.ts finish()/line 1191 or wire_ui_minion askInner prefixing; Ryzen's welcome.json name is literally 'Ooverlord' (GET /mission/api/welcome) while the model writes 'overlord:', and the exact-match strip left both. watch out: the saved Welcome name itself is still data (owner can rename it); explicit to=machine:<node> replies use the machine label as prefix, a different design (R47), not changed. Tests: mission assist/r149_name_prefix.test.ts, aux-node wire_ui_minion.test.ts (R149).
