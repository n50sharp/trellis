---
title: "term.run records its result under the caller's request id"
author: Heng
date: 2026-11-25
branch: e2e-ui
id: l-175dfbe2
scope: repo
status: active
src: agent
touches:
  - "core/internal/api/api.go#extractRequestIDAndCleanParams"
  - "core/internal/api/ui.go#dispatchUI"
---

decided: api.go strips request_id from params (idempotency key) before dispatch, so term.Params.RequestID was always empty in dispatchUI and the Runner minted its own 't-<hex>' id: the minion's terminal_result never matched the owner's terminal_requested / terminal_decided. The id named in params now travels in ctx (requestIDKey, requestIDFrom, paramRequestID in api.go; not the top-level request_id, which the aux client fills with its own UUID idempotency key, so the first fix with only the top-level id still minted ids on the live rig) and dispatchUI fills Params.RequestID from it; a call with no id at all still gets a minted one. Found by e2e009 U5. TestTermRunOverRPC sends both a top-level transport id and the params id and asserts the four results carry r1..r4. ruled out: adding request_id back into params for every method (it would break the idempotency fingerprint, which hashes the cleaned params). watch out: any handler that records the call in the ledger and wants the caller's id must read requestIDFrom(ctx), not params.
