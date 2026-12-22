---
title: "The class of a desktop act (Save, Send, Delete, Buy) is only recorded, it no longer raises an ask"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_a2525532
cost: { minutes: 9, tokens: 143216 }
id: l-04e4de34
scope: repo
status: active
replaces: l-9d6b347b
src: agent
touches:
  - aux/packages/pane/src/desktop/driver.ts
  - aux/packages/pane/src/desktop/driver.test.ts
  - aux/packages/pane/src/driver/safety.ts
---

## Decided
sensitiveAct(), sensitiveKey() and opClass() in aux/packages/pane/src/desktop/driver.ts return the class ("none", "send", "delete" ...). It goes to the gate's ActInfo (irreversible, irreversible_class) and to the step's sensitive_class, so the owner can see afterwards what was done. No ask follows from it, because the owner said on 22 Dec 2026 that desktop use needs no permission (cu40).
Still true from cu3: the words are the web panes' own (driver/safety.ts classifyAction + isSensitiveAct, imported, not copied); only invoke/toggle/select and the clicks are classed by name; an AutomationId is split from camel case, a Name is not; a control with no Name and no AutomationId is submit_unknown_form; a learned op is classed by its steps, not by its own name.
## Tried and ruled out
Dropping the classifier with the ask: the audit row would lose sensitive_class.
## Watch out
`batched` on desktop_act changes nothing now and the node does not read it. It is left in the tool schema because tests outside cu40's files pin it (tools/src/pane.test.ts, agent-runtime/src/pane-host.test.ts and session_store.test.ts). sensitive_batched does not exist any more.
isSensitiveAct still decides asks for web pages (pane/src/driver/actions.ts, mission/src/browserext/service.ts); do not change it for the desktop's sake.
