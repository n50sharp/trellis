---
title: "Windows desktop acts ask on Delete/Buy/Send/Save/Upload and unnamed controls, never batched"
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_b8b26d54
cost: { minutes: 16, tokens: 144966 }
id: l-9d6b347b
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/desktop/driver.ts
  - scripts/v132_cards.py
  - docs/v1.4.0/cu8d-allowed-apps-list.md
  - aux/packages/pane/src/desktop/driver.test.ts
  - aux/packages/pane/src/driver/safety.ts
  - aux/packages/pane/src/desktop/replay.ts
---

Decided: desktop/driver.ts sensitiveAct() runs the UIA node's ControlType + Name + AutomationId through the web classifier (driver/safety.ts classifyAction kind click + isSensitiveAct, imported, not copied) for the verbs invoke/toggle/select; allow() then asks even when the trust gate says allow (the gate adds asks, never drops a sensitive one, same as actions.ts needsApproval), and only one ask per act (Apprentice confirm + sensitive is one ask). A node with no Name and no AutomationId asks for every verb (fail closed, class submit_unknown_form). AutomationId is split from camel case (DeleteButton -> Delete Button) because the classifier uses word boundaries; names are not split (Dropdown must not match drop). Learned ops: opSensitivity() looks at each invoke/toggle/select step's id/name/type; the op's own name and description are NOT read. act() and DesktopOpRunner.call() take batched:true: a sensitive act answers sensitive_batched with the control's plain name, sends and asks nothing (opSensitivity ran before the approval); the op host passes batched through asAppOpHost. Gate: driver.test.ts reads the word lists out of safety.ts source (classifierWords) and drives every word through act and op; it fails loudly if a regex there gets a shape it cannot read. Ruled out: exporting the regexes from safety.ts (not an owned file), classifying setvalue/focus/expand by name (a field named Delete reason is not a delete). Watch out: not done here: pointer/keyboard verbs (cu6a), tool schema carrying batched (cu7, the tool does not pass it yet), consent store (cu8); a Space/Enter on a focused Delete is not seen by this check. Unverified: none of this ran against the real Windows UIA helper, only the fake layer on Ryzen WSL.
