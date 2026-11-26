---
title: Overlord loopback for local panes
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_5cd067e5
cost: { minutes: 3, tokens: 69655 }
id: l-c04b792a
scope: repo
status: active
src: agent
---

Cause: live.Service.Subscribe on role overlord only allowed live.frame/overlay/withheld (roleKinds), so the overlord's own pane controller (aux panes.ts connectLive live.watch/lease/input) got E_BAD_REQUEST and the canvas live.watch for an overlord-local pane reached nobody. Decided: roleKinds[overlord] now also allows watch/lease/input, and Service.Publish on an overlord delivers in-process (publishLocal, no signing, no NATS) when the kind is M2O or the target is this node's own id. Ruled out: sending to own NATS subject (realm-signed watch fails the expected-sender check and own key is not pinned). Watch out: live.lease Request to self still goes over NATS and is not looped back; minion kinds unchanged.
