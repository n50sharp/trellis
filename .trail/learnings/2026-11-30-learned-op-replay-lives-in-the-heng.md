---
title: Learned-op replay lives in the pane package behind a host interface
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_aa157ff6
cost: { minutes: 1, tokens: 2638 }
id: l-8d8826f4
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/driver/op_call.ts
  - THIRD_PARTY_NOTICES.md
---

Decided: the replay engine is aux/packages/pane/src/driver/op_call.ts (buildOpRequest, extractPath, OpPacer, callOp, OpRunner) with structural types only, because @trellis/pane does not depend on @trellis/skills and @trellis/tools does not depend on @trellis/pane. app_op (tools/src/app_op.ts) is a thin tool over an AppOpHost that hangs off PaneToolHost.appOps; a host without appOps hides app_op and pane_act kind read answers E_UNAVAILABLE. Signed-in ops run via CDP Runtime.evaluate of an async fetch with credentials include in the app's own pane; the expression never contains the word cookie (a test pins it), so no login value passes through aux. auth none ops go through the egress fetch, which the tool passes per call as ctx.fetch (the web tool's path), GET only. Pacing is OpPacer, 1 s +/-30% per host, the slot reserved before sleeping so parallel calls queue. Trust mode: OpRunner asks the pane's gate with a page_tool, state_changing false ActInfo (label op:<name>); confirm calls deps.approve, draft is not run. The timeline step is OpStep tier API with args and result as sha256 only (no body, no arg values). Registry got ToolSpec.untrusted, which sets details.untrusted on every result of that tool. pane_act gained kind read (text words pick an op through OpRunner.match: two shared words and no tie; or op plus args). Checks understood: {status} and {path, exists}; other shapes are ignored until R75-5 fixes them. Tried and ruled out: vendoring API-Anything code (not available offline, THIRD_PARTY_NOTICES.md is outside this card's files; the in-page fetch idea and the pacing numbers were rewritten); editing PaneDriver.act or the overlay tier union (outside this card's files). Watch out: the engine has no caller in aux-node yet. Wiring it takes (1) an OpRunner in the aux-node PaneController with ops from driversForApp(...).read_ops, gate = driver.modeProbe, approve = the owner approval card, record = ledger op_called plus overlay step, egressFetch from core; (2) a pane.op RPC and CorePaneHost.appOps in agent-runtime/src/pane-host.ts that forwards without fetch so the node uses its own egress; (3) tier API in the overlay union. op_call only reports login_expired, rate_limited, op_check_failed and op_extract_missing; marking an op stale and the 429 cool-down belong to R75-5. fleet_status.test.ts announceMinionPageUrl (refresh timer) is timing-flaky under the full accept run and passes alone.
