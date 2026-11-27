---
title: Live model list reaches the core via ctx.core.endpoint
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_af91f8e2
cost: { minutes: 2, tokens: 40354 }
id: l-dc97413d
scope: repo
status: active
replaces: l-2ab2f611
src: agent
---

Corrects the earlier note: the core sets TRELLIS_CORE_SOCKET only for agent processes it launches, NOT for the aux service (started by its own unit with --socket). So the model-list endpoint cannot come from that env var. Decided: missions.ts startMissions passes coreEndpoint: ctx.core.endpoint into wireUiOverlord (one-line edit outside owns, asked for by the reviewer); wire_ui_overlord.ts uses deps.coreEndpoint, falling back to $TRELLIS_CORE_SOCKET only for manual runs. MissionsCorePort has no endpoint field, so the old port.endpoint lookup was always undefined and was removed. Test: wire_ui_overlord.test.ts 'startMissions carries ctx.core.endpoint' serves /egress/nous/v1/models on a real unix socket. Watch out: a startMissions caller with core:null and only missionsCore (tests) still gets the builtin list.
