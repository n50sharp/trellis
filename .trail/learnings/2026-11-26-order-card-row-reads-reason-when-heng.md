---
title: Order card row reads reason when the core sends no decision field (a Deny showed as approved)
author: Heng
date: 2026-11-26
branch: acloop
id: l-fe3f0826
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/trust/orders.ts#createOrderGrouping"
  - aux/packages/mission/src/trust/orders.test.ts
---

Live check on 0.9.15-ui: four Denies pressed in Agent Chat were refused by the pane controller (pane_action result denied) but the mission order card listed every row as (approved), and the chat panel that draws these rows would flip a denied card to Approved. Cause: orders.ts read decision or outcome from the approval_decided payload, but the core payload (audit.Approval) has request_id, digest, risk, approver, reason only; the broker records reason denied for a deny with no reason text, so the missing field made every decision approved. Decided: orders.ts falls back to reason (starts with deny means denied). Watch out: a custom deny reason text that does not start with deny still reads as approved; the real fix is a decision field in audit.Approval (Go, schema), not done here.
