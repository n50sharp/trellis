---
title: "cu42 slow-to-answer: dispatch tick scans ledger every 5 s"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_ff44c9ac
id: l-7445b83f
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/fleet.ts
  - aux/packages/fleet/src/dispatch/send.ts
  - core/internal/api/api.go
  - core/internal/api/api_windows.go
---

Decided (diagnosis only, no product edits): docs/v1.4.0/cu42-slow-to-answer-diagnose.md. Primary defect found in code: aux/packages/aux-node/src/fleet.ts:389 (DEFAULT_TICK_MS=5000) -> aux/packages/fleet/src/dispatch/send.ts:173 (calls this.minions() before checking ready.length===0) -> fleet.ts:313 (calls ctx.agents!.listAgents() when selfRunner active and self absent from onlineMinions) -> wire_turns.ts:406 (minionAgentsPort, uncached agent.list RPC) -> api.ts:316 -> agents.ts:931 -> sessions.ts:298 (countSessionsByAgent), which reads ALL user_msg, assistant_msg and bg_job_run from seq 1 through auxCoreClient every 5 s (landed 2026-11-27 in d0401ddb). With core/internal/api/api.go:1271-1278 sending both payload and base64 payload_ct (~2.33x wire + ~400 B envelope), overlord messages alone (4,835 rows, 33 MB) produce ~78.8 MiB/tick = 2.31-4.62 GiB / 5 min (30-60 ticks) + 740 idle empty polls = 1,070-1,400 calls/5 min, matching measured ledger.read:1114:2675284.6kB. Secondary code bugs: fleet_status.ts:168-169 drops the 3rd arg kinds on ledgerRead/ledgerReadImported (turning overlord_chat.ts:92,98 createMissionScan into a full 404-call ~578.5 MiB scan); wire_learn.ts:968-969 recommendationLines has no kinds filter; core/internal/api/api_windows.go:65 calls DisconnectNamedPipe immediately on Connection: close POST /live.publish (panes.ts:305), separate fault from the ledger reading. Ruled out from rpc_top: socketFleetCore.call raw-socket callers (fleet.ts:632: toolFeed, createFindingsFeed, agentSkillsDirs, pollSelf, rules/api.ts, trust/audit.ts) and agent-runtime child processes (idle_capsule.ts, session_store.ts, model_call.ts). NOT done / NOT proven: live Ryzen caller attribution (no Ryzen run allowed; proposed cu43 fix card).
