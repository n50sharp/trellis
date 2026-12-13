---
title: "T5b test merge: helper renames must not touch strings, and A3 line savings are optimistic"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_03d44cb7
cost: { minutes: 25, tokens: 160866 }
id: l-1a20ee9a
scope: repo
status: active
src: agent
touches:
  - aux/packages/tools/src/app_learn.test.ts
  - aux/packages/agent-runtime/src/pane-host.test.ts
  - aux/packages/agent-runtime/src/recall_query.test.ts
  - aux/packages/agent-runtime/src/session_warm_r200.test.ts
---

Decided: merged 12 A3 groups (agent-runtime *_r200/recall_*/vision_*/pane-host, tools memory_manage/app_learn/pane, browser-ext sidepanel_*, pane click_reliability, memory recall_m3, aux-sdk redact) into the keep file, every test() title verbatim, identical rig helpers kept once (pane click_reliability + backend_node_r154 share quad/ax/mock/driverFor), copies of CATALOG/PROFILE that differ only by model id derive from the first ({...CATALOG[0], id}) in agent-runtime session_warm_r200.test.ts and recall_query.test.ts. Real saving 324 lines, not A3's ~913: most 'shared rigs' (pageNode/fakeNode/withServer, ctxWith, setup) differ in behaviour, so only exact copies were merged. memory/src/redact.test.ts was dropped: its two titles exist verbatim in aux-sdk/src/redact.test.ts, so memory loses 2 passes (108->106), unique title set unchanged. Ruled out: wrapping each dropped file in describe() (adds suite titles), rewriting fake nodes to one factory (behaviour risk). Watch out: renaming a colliding helper with a word-boundary regex also hits words inside regex/strings (app_learn D77 asserted /exploring session/ and became session_d77); grep each renamed name in quotes after a merge. sidepanel_d79 stubs globalThis.document/chrome and imports sidepanel.ts at load: harmless for sidepanel_api.ts (it never reads them) but any new test in sidepanel_api_flow.test.ts now sees those globals.
