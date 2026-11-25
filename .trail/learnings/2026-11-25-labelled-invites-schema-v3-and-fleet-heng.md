---
title: "Labelled invites: schema v3 and fleet.invites"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_79f908ef
cost: { minutes: 10, tokens: 66261 }
id: l-892b39f8
scope: repo
status: active
src: agent
---

Decided: invites.label added by a v2->v3 branch in registry.migrate (ALTER TABLE only) because the generic path rebuilds nodes from nodes_v1 and would break on a v2 db. Invite state (valid|used|expired) is computed in Registry.Invites from used_by and expires_at vs r.now(), so a fake clock works. fleetd.InvitesFrom(ctx, reg) holds the logic so the api test can use it without building a Runtime; Runtime.ListInvites just calls it. Label check lives in BuildInstallLine (<=64 chars of [A-Za-z0-9._ -], trimmed). Watch out: bump schemaVersion again only with a matching branch in migrate.
