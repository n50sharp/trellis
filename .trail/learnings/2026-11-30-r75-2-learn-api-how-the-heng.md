---
title: "R75-2 Learn API: how the agent reaches it and what is wired"
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_efba3fc7
cost: { minutes: 1, tokens: 1595 }
id: l-980dfe28
scope: repo
status: active
replaces: l-db71885e
src: agent
touches:
  - schema/v1/core-api.json
  - core/internal/events/events.go
  - schema/v1/events.json
  - aux/packages/aux-sdk/src/types.ts
---

Decided: the agent's app_learn rides the existing pane.act proxy as request {kind:'app_learn', action, app_name?} (agent-runtime/src/pane-host.ts CoreAppLearnHost), NOT a new core method: a new pane.* method would touch core api.go, gen/main.go, schema/v1/core-api.json and api_compat. aux-node/src/panes.ts paneRpcCall intercepts kind app_learn before ctl.act and calls wire_learn.ts agentLearn(), a module-level handler createLearnWiring sets and close() clears (E_UNAVAILABLE when the node has no wiring). pane_id '*' means 'my own session' for stop/status; the handler only lets an agent reach panes of ctl.list(agentId). loop.ts adds agentAppLearnTools(opts.paneHost): app_learn is offered only when the host has an appLearn (a mock paneHost without it gets no tool). wire_services.ts now passes blobPut (core blob.put via CoreClient.invoke, base64, 4 MiB max; larger or failing falls back to the 0600 file under <state>/learn-api), machine (os.hostname by default), onStop (polls core stop.status local/fleet every 2 s and ends every session with reason node_stop), and calls learn.api.stopAll + learn.close on close. Ledger: learn_api_started/_capture/_stopped are now core kinds (core/internal/events/events.go, schema/v1/events.json: enum, $defs.EventKind.enum AND kinds, all three lists); the local events.jsonl mirror is gone. Ruled out: a second events path; a new core RPC. Watch out: (1) the SDK CoreClient maps an unknown error code (E_NEEDS_APPRENTICE) to E_UNKNOWN and keeps the real one in err.rawCode; app_learn.ts err() reads rawCode first, so the agent gets the 'learning needs Apprentice mode' words. (2) startServices uses the module-singleton runApprovals for the card and the mode, so tests set the mode with runApprovals.setMissionMode. (3) Node strip-only TS: no constructor parameter properties in pane-host.ts. (4) aux/packages/aux-sdk/src/types.ts event kind union was not updated (wire_learn casts the append); add the three kinds there if a typed caller needs them. (5) Writes are captured but flagged write:true; never turn them into ops (R75-3).
