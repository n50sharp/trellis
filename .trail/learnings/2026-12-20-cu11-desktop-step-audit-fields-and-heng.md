---
title: cu11 desktop step audit fields and Audit rows
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_e8d2a177
id: l-25c0e6d5
scope: repo
status: active
src: agent
touches:
  - schema/v1/events.json
  - core/internal/events/events.go
  - core/internal/api/api.go
  - core/internal/ledger/ledger.go
  - aux/packages/pane/src/desktop/driver.ts
  - aux/packages/pane/src/controller/app_ops.ts
  - aux/packages/mission/src/trust/audit.ts
  - aux/packages/mission/static/audit-tab.mjs
---

DECIDED: Checked schema/v1/events.json (pane_action has no additionalProperties:false), core/internal/events/events.go (PayloadFields only checked in events_test.go), core/internal/api/api.go handleLedgerAppend (passes payload through untouched), and core/internal/ledger/ledger.go Writer.Append (accepts extra fields and unknown kinds like op_called), so no schema/core edit was needed. Added optional audit fields (app_id, verb, route, level, point, ref, target_type, target_name_sha256, sensitive_class, approval_ticket_id, before_shot_sha256, after_shot_sha256, chars) to DesktopStep in aux/packages/pane/src/desktop/driver.ts using resolveAppId (driver.ts:41) reusing cu8's appIdentity, sha256(Buffer.from(shot.jpeg,'base64')) matching wire_learn.ts, and sha256(node.name). Updated opCalledPayload (aux/packages/pane/src/controller/app_ops.ts:97) to preserve s.tier instead of hardcoding API, omit undefined op/args_sha256, allowlist desktop audit fields, and never copy raw text/value. Updated aux/packages/mission/src/trust/audit.ts to include op_called in executions, extract allowlisted desktop fields (isDesktopEvent :133, desktopFields, handleAudit :305), and format desktopSummary (:160, called in summarize :189) so desktop pane_action/op_called never leak payload.text. Kept CSV COLS unchanged. Added desktopModel (aux/packages/mission/static/audit-tab.mjs:193) and rendered desktop meta with textContent and full-hash title attributes. RULED OUT: calling layer.windows() unconditionally in DesktopOpRunner.call before allow() broke existing driver.test.ts assertions expecting uia.calls to be [] on denied/drafted runs; fixed at driver.ts:355,378 by deferring window lookup until consent is enabled or allow() passes. WATCH OUT: consent.ts, owner_ask.ts, and aux-node/src/panes.ts are outside cu11 owns, so DesktopDeps.approve was widened to accept optional ticket_id/request_id, but live askOwnerToRun/DesktopConsent do not yet emit ticket ids and panes.ts still calls recordOpEvents with op_called (not pane_action). NOT DONE: live wiring of ticket_id in owner_ask.ts/consent.ts, and Ryzen live helper.test.ts hang observed once on retry run /tmp/ryzen-test-27241e190e-1617617.log (passed cleanly on retry commit 5bdd08c5).
