---
title: "v1.4.7 nc4: lost answers on desktop acts return uia_outcome_unknown"
author: Heng
date: 2026-12-23
branch: sf/trellis-harness/t_d1a25a06
id: l-164ef640
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/desktop/types.ts
  - aux/packages/pane/src/desktop/helper.ts
  - aux/packages/pane/src/desktop/driver.ts
  - aux/packages/tools/src/app_op.ts
  - aux/packages/pane/src/desktop/replay.ts
---

decided: Added uia_outcome_unknown to UiaErrorCode (aux/packages/pane/src/desktop/types.ts:106), CODES and ACT_METHODS (act, input, closeCreated, close) in aux/packages/pane/src/desktop/helper.ts:59-65. UiaHelperClient.request tracks Pending.written (set true only in the socket.write callback with no error) and rejects with uia_unavailable before writing when closed/destroyed/unwritable or on write error. When the link drops (helper.ts:191-192) or the request timer fires (helper.ts:239-240) for a written ACT_METHODS request, it rejects with uia_outcome_unknown telling the model it may have happened and to take a new desktop_snapshot and check before doing it again. Read/picture methods (windows, snapshot, read, capture, etc.) stay uia_timeout/uia_unavailable, and explicit helper uia_timeout replies (such as cu47 partial typing) pass through unchanged. DesktopDriver.act maps uia_outcome_unknown to verdict outcome_unknown (aux/packages/pane/src/desktop/driver.ts:117) and calls this.moved(win) in catch (driver.ts:584) to drop the kept picture and refs of that window (and its dialog/owner). DesktopOpCode includes uia_outcome_unknown (driver.ts:252); replay.ts withHeal only retries uia_stale so state-changing ops never repeat. app_op.ts formatOpFailure (aux/packages/tools/src/app_op.ts:97) omits any Next rung line for uia_outcome_unknown, appOpTool sets details.verdict=outcome_unknown (app_op.ts:141), and nextOf returns look_again with a check-first hint (app_op.ts:388,400). ruled out: Changing the 30_000 ms input request line in helper.ts (breaks cu47 regex test in helper.test.ts and is out of scope); using a fake timeout override in production (tests use mock.timers for setTimeout instead). Rule out adding launch to ACT_METHODS for this card (scoped to clicks, typing, control actions, closeCreated/close). watch out: aux/packages/pane/src/desktop/replay.ts UiaRunCode is outside owns: so it does not list uia_outcome_unknown statically (asRunError still passes it through at runtime, matching existing missing codes like uia_ambiguous_window). NOT done: no live Ryzen desktop run, no install, no deploy, no push, no change to uia-helper.ps1 or web page actions.
