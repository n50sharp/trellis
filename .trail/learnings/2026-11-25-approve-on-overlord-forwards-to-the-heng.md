---
title: approve on overlord forwards to the owning minion
author: Heng
date: 2026-11-25
branch: main
id: l-86a326ac
scope: repo
status: active
src: agent
---

Decided: fleetd canvas approve() falls back to the owning node when the local broker has no such request: live.lease op decide_approval, answered by the minion live service via its local broker (app.act only, decider human:<login>). Approvals live on the broker of the node that raised them; the overlord never holds a copy.
