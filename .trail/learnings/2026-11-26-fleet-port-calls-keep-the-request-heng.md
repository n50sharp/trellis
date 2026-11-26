---
title: fleet port calls keep the request_id named in params
author: Heng
date: 2026-11-26
branch: e2e-ui
id: l-31618673
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/fleet.ts
---

decided: aux-node fleet.ts rpcLine (used by socketFleetCore.call) overwrote params.request_id with a fresh UUID, so the minion's term.run reached the core with a uuid and the ledger terminal_result never matched the owner's t-<ulid> terminal_requested/decided (e2e009 U5; the core-side fixes in api.go were correct but never saw the id). rpcLine now keeps a non-empty string params.request_id and only mints one when the caller named none; the top-level request_id stays a fresh transport idempotency key. fleet_rpc_id.test.ts drives createTerminalHandler -> socketFleetCore -> fake core socket and asserts params.request_id is t-OWNER1 and the terminal.out carries it. ruled out: fixing it only in the e2e test or in wire_ui_minion (the clobbering is in the shared rpcLine). watch out: any other caller of the fleet port that passes params.request_id now has it honoured; the core still strips it from params before the idempotency fingerprint.
