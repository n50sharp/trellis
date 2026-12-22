---
title: "Desktop audit rows carry the act's class without any approval ticket, and the core takes them so"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_a2525532
cost: { minutes: 10, tokens: 143216 }
id: l-1e42b478
scope: repo
status: active
replaces: l-25c0e6d5
src: agent
touches:
  - aux/packages/pane/src/desktop/driver.ts
  - aux/packages/pane/src/controller/app_ops.ts
  - aux/packages/mission/src/trust/audit.ts
  - aux/packages/aux-node/src/panes.test.ts
---

## Decided
A Save or Send on the desktop writes its row with sensitive_class and no approval_ticket_id (cu40), because nobody is asked. The core does not need a ticket: core/internal/api/api.go handleLedgerAppend and ledger.go Writer.Append pass the payload on as it is. The panes.test.ts cu40 test drives the node wiring and prints such a row.
Still true from cu11: DesktopStep's audit fields (app_id, verb, route, level, point, ref, target_type, target_name_sha256, sensitive_class, before/after_shot_sha256, chars) go through opCalledPayload's allowlist in controller/app_ops.ts; typed text and control names are never copied, only counts and hashes. mission/src/trust/audit.ts shows them; the CSV columns are unchanged.
DesktopOpRunner.call looks the window up before the gate, because the fixed refusals need the window. So a drafted or denied op has read the window list and the elevation, but sent nothing.
## Tried and ruled out
Asserting "no layer call at all" on a drafted run: too strict now; assert that no act or input was sent.
## Watch out
approval_ticket_id appears only when a trust gate confirms, which the node's own gate does not do. The core was checked by reading, not by a live run.
