---
title: "live.Service.Request loops back to the overlord's own node"
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_2052dbfb
cost: { minutes: 4, tokens: 45838 }
id: l-cbb787f7
scope: repo
status: active
src: agent
---

Decided: Request to this overlord's own node id is handed in-process to the local live.lease/live.input subscriber via requestLocal (reply returns on a channel through Reply, pendingReply.local); nothing signed, no NATS, so the expected-sender check and 'no responders' no longer break Take over/Pause/Hand back/input/decide_approval on n-local panes. Covers every canvas.go caller since they all use live.Service.Request. Watch out: no local subscriber -> E_UNAVAILABLE; minion/unknown targets still use NATS. Mirror any new Publish loopback in Request.
