---
title: "Add-on tab acts ask the owner before Delete, Buy, Send, Save or Upload"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_ad792ba9
cost: { minutes: 26, tokens: 14429 }
id: l-00f74245
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/browser_ext.test.ts
  - aux/packages/aux-node/src/panes.test.ts
  - aux/packages/aux-node/src/wire_learn_repair_ext.test.ts
  - aux/packages/mission/src/browserext/browserext.test.ts
  - aux/packages/aux-node/src/browser_ext.ts
  - aux/packages/aux-node/src/panes.ts
  - aux/packages/mission/src/browserext/service.ts
  - aux/packages/tools/src/owner_ask.ts
---

## Decided
mission/src/browserext/service.ts BrowserExtService.act now runs the pane's own verdict (pane/src/driver/safety.ts classifyAction + isSensitiveAct, imported by relative path like learn/ops_wire.ts; no copy) before toExtAction for click, type, select and key, and awaits the new option approve (ExtApprove). Deny or timeout -> code approval_denied, result denied, nothing sent to the add-on; no approve option -> E_FORBIDDEN refused (fail closed). A batch asks per sensitive step and stops at the first deny (act() recursion). The words come from targetsOf(): role and name per ref from the last snapshot text (browser-ext snapshot.ts formatElementLine: [e7] button "Delete"; older unquoted '[e1] button Save' too) plus refs[] {ref, role, name}. A click by text is judged by its text; a bare key by tab.focusRef (the ref last typed into, clicked or selected). Audit payload irreversible is now true for an asked act.
aux-node browser_ext.ts extOwnerApprove builds approve on tools owner_ask.ts askOwnerToRun (core escalate app.act confirm, notice -> agentControl.onApprovalNotice with the ext pane id, watch -> localDecisions.watch); panes.ts passes it into createBrowserExt (PanesContext.extApprove is the test seam). owner_ask.ts got optional pane_id, kind, class, origin, summary; left out, a terminal ask is byte-identical (owner_ask.test.ts checks it), and a browser deny says 'the action was not done' instead of 'the command was not run'.
## Tried and ruled out
Clearing the names on every click (as tab.sensitive is cleared): that made the second Delete of a batch unknown and so unasked. Names are cleared only on a page change: navigate, or a new url from tab_attached, snapshot or act_result (pageChanged).
## Watch out
A ref with no known name (no snapshot yet, or after a page change) is judged as a plain click and does NOT ask (R73: no doubt asks for plain or x/y clicks); safety depends on the agent reading the page first, which it must do to get refs. A bare Enter with no known field DOES ask (classifier: submission-key on unknown focus). Not done here: whether a mission page should open in the owner's browser at all (k12 plainStamp, owner question). Test rigs that click Save/Delete on an add-on tab need approve: async () => ({ approved: true }).
