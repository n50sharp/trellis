---
title: machines_online counts registry-active nodes minus unhealthy heartbeats
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_78a71ff7
cost: { minutes: 1, tokens: 43621 }
id: l-e5ed77eb
scope: repo
status: active
src: agent
---

fleet.status on an overlord (core fleetd.Status, internal/fleetd/ops.go) has nodes[] = registry.Node {node_id, state pending|active|quarantined|revoked, host, os, last_seen} with NO role field, and health[] = heartbeat.NodeState {node_id, state healthy|unhealthy, missed, info}. The old machinesOnline in aux-node/src/wire_ui_overlord.ts filtered role===minion, which never matched, so the Operation page said 0 machines online. Now: active nodes not listed unhealthy; nodes without a heartbeat yet count. Errors log one warn and answer 0. Tests use the real shape. Watch out: do not reintroduce a role filter on nodes.
