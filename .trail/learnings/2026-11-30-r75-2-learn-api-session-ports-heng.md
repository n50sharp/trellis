---
title: "R75-2 Learn API session: ports, gaps left for follow-up cards"
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_efba3fc7
cost: { minutes: 16, tokens: 261417 }
id: l-db71885e
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/driver/netcapture.ts
  - aux/packages/pane/src/driver/netcapture.test.ts
  - aux/packages/mission/src/learn/apilearn.ts
  - aux/packages/mission/src/learn/apilearn.test.ts
  - aux/packages/tools/src/app_learn.ts
  - aux/packages/tools/src/app_learn.test.ts
  - core/internal/events/events.go
  - schema/v1/events.json
  - aux/packages/mission/src/learn/types.ts
  - aux/packages/mission/src/learn/service.ts
---

Decided: the Learn API session (mission/src/learn/apilearn.ts ApiLearnService) is port-based so it needs no CDP: ports.mode/approve/openCapture/saveCapture/audit/steps. aux-node/src/wire_learn.ts createLearnWiring binds them: mode = run_approvals currentMode() ('advisor' is Apprentice in the ledger), the ONE approval card = a RunApprovals.request decided on THIS machine (minion page or overlord Agent Chat, no new approval UI), capture = pane/src/driver/netcapture.ts NetCapture on the pane's existing page CdpSession (Network.enable only while the session runs, Network.disable on stop). Noise filter (ASSET_EXT, DENY_RESOURCE, ANALYTICS, scripted-only data types) is ported from API-Anything src/learn.ts at 5787947 with the MIT notice in the file header; no site specs, no cookie import, no registry. Calls link to R72 Watch-me steps by time: Recorder now keeps recorder.times parallel to steps, LearnService.stepTimeline(paneId) exposes them, ApiLearnService links each call at capture time (so a Watch-me recording saved before Stop still links). Ruled out: editing owner_ask.ts askOwnerToRun for the card (its notice says 'Run in the terminal'; run approvals fit Apprentice better); one ledger event per call (batched 20 per learn_api_capture, hashes only, no path or body). Watch out: (1) core ledger kinds are a CLOSED list (core/internal/events/events.go, schema/v1/events.json) with no learn_api_started/_capture/_stopped, so ledger.append likely refuses them; wire_learn audit() always mirrors them to <state>/learn-api/events.jsonl and swallows the core error. A core+schema card must add the 3 kinds. (2) saveCapture uses core blob.put only if wire_services passes blobPut (not wired; owns forbade it), else a 0600 file under <state>/learn-api purged after 7 days. (3) app_learn (tools/src/app_learn.ts appLearnTools) is NOT registered anywhere yet: tools/src/index.ts export and agent-runtime pane-host.ts/loop.ts must add a core-backed AppLearnHost (needs a core/aux-socket method, pane.* style) and wire_services must pass blobPut/onStop/machine and call close(). Until then the owner path is POST /mission/api/learn/api/start|stop, GET .../status. (4) The Apprentice gate lives in the node (E_NEEDS_APPRENTICE), not in the tool, so the agent cannot skip it by lying about its mode. (5) Writes are captured but flagged write:true; never turn them into ops (R75-3).
