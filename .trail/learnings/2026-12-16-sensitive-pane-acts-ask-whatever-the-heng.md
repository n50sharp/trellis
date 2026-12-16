---
title: Sensitive pane acts ask whatever the trust gate answers
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_6bb50ea2
cost: { minutes: 8, tokens: 137495 }
id: l-108f304f
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/runner/card_sensitive.test.ts
  - aux/packages/pane/src/controller/act.test.ts
  - aux/packages/pane/src/controller/owner_chat.test.ts
  - aux/packages/pane/src/driver/mode_gate.test.ts
  - aux/packages/pane/src/driver/safety.test.ts
  - aux/packages/pane/src/driver/safety.ts
  - aux/packages/pane/src/driver/actions.ts
  - aux/packages/pane/src/driver/snapshot.ts
  - aux/packages/pane/src/driver/click_reliability.test.ts
---

Decided: PaneDriver (actions.ts runSingle) sets needsApproval = isSensitiveAct(classification) || gate says confirm. isSensitiveAct (safety.ts) is true only for reason irreversible-* and submission-key, so R73 holds: a gate allow (minion gate, owner-chat allow) still drops the doubt asks (coordinate-click, unknown-focus, framed-focus, clipboard-paste...). In Agent Chat a Delete/Buy/Send/Save/Upload now asks too. PaneActor.setModeGate keeps operator_batch_confirmed off any act with info.irreversible. Save, Upload, Import, Attach a file and input type=file are class send (no new class in the cedar schema), so aux-node fast_route irreversibleLabel also treats those labels as irreversible.
Ruled out: a plain OR with risk === APPROVAL, because it would ask on every raw x/y click with no target.
Watch out: classifyAction returns the FIRST matching reason, so a doubt reason returned before a sensitive one silently removes the ask under an allow gate. Two were reordered for this: Space on an irreversible target now comes before framed-focus, and type+submit's Enter now comes before coordinate-type-unknown-target. Add any new doubt rule after the sensitive ones.
Not done here: the browser add-on path (mission browserext/service.ts act) does not use this gate; that is card sf2. A raw x/y click whose probed node carries no aria-label/value/name (a <button>Delete</button> with only text) has no words to class and stays unasked under an allow gate.
