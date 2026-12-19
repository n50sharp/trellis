---
title: "Owner ask: ticket ttl_s is 900, the local wait is separate (k62i)"
author: Heng
date: 2026-12-19
branch: sf/trellis-harness/t_014dc252
cost: { minutes: 1, tokens: 2124 }
id: l-e27aa026
scope: repo
status: active
src: agent
touches:
  - aux/packages/tools/src/owner_ask.ts
  - core/internal/broker/service.go
---

DECIDED: askOwnerToRun (aux/packages/tools/src/owner_ask.ts) now sends ttl_s = OWNER_ASK_TICKET_TTL_S (900) in the app.act escalate; the wait the owner sees (waitMs, 120 s default, wait_ms in the notice) is unchanged. CAUSE (proved by the red test, a real Ryzen run): the core broker refuses any app.act ttl_s other than 900 (core/internal/broker/service.go ~L222, appActTTL in appact.go L20), and owner_ask.ts sent ceil(waitMs/1000)=120, so EVERY owner ask (terminal command and add-on browser tab: type+submit, Delete/Buy/Send/Save/Upload) failed at once with 'could not ask the owner (broker: app.act ttl_s is fixed at 15m0s)'. It was the ask built wrong, not plan approval and not Supervisor mode; tools/src/fleet_work.ts and mission/src/assist/approvals.ts have no escalate or askOwner, so no path skips or grants an ask. The pane's own ask (pane/src/controller/act.ts ~L1052) already sends 900. RULED OUT: plan-approval auto-grant (nothing says typing is covered); making the core accept other ttls (out of scope). KEPT: the password/payment/one-time-code refusal in mission/src/browserext/service.ts is untouched (guard test: browserext.test.ts 'typing into a password field is refused'). WATCH OUT: the ticket now outlives the local wait (15 min vs 120 s); an Approve after the wait timed out is never consumed by the dead wait, a new ask raises a new ticket. Any new app.act escalate caller must send 900 or omit ttl_s. NOT DONE: no live mission run by this card; the live proof (type+submit in a mission) needs the rebuilt node installed on Ryzen.
