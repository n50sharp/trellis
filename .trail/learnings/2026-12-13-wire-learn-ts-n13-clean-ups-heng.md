---
title: "wire_learn.ts N13 clean-ups: askOwner, origin.ts, machine name, keyCode, uniqueName, atomicWriteFile"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_2c0169f8
id: l-8c29eb29
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/origin.ts
---

Decided: extracted askOwner(approvals, {tag, what, mission, minion, waitMs, signal, onTimeout}) in aux/packages/aux-node/src/wire_learn.ts for toolsPort.approve, approveHostFor, runDeleteAll, and sourceHostImpl.approve; moved URL origin parsing to aux/packages/aux-node/src/origin.ts (originOf returning null for invalid or opaque 'null' origins, plus sameOrigin) with explicit caller fallbacks; resolved hostMachine and cardMachine once in createLearnWiring; replaced KEY_CODES with keyCode(key); dropped watchApprovalsAgent; shared takenNames(origin) in uniqueName/nameTaken to call service.list() once; replaced skills/src/common.ts atomicWrite with @trellis/aux-sdk atomicWriteFile. Ruled out: mission parse.ts originOf (http/https only) and tools owner_ask.ts askOwnerToRun (core escalate RPC, not RunApprovals); merging startWatchOnce and ext.setLearnHandler approvals into askOwner because they race looked.lateFail and check runApprovalRanOut(approval). Watch out: runDeleteAll still needs to distinguish timeout vs deny in its message (handled via onTimeout); originOf returns null for opaque 'null' origins like about:blank/file:, so callers explicitly write ?? '' or ?? found.origin.
