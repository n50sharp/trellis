---
title: "live service reads the minion's fleet identity on every publish"
author: Heng
date: 2026-11-25
branch: e2e-large
id: l-c6380425
scope: repo
status: active
src: agent
touches:
  - "core/internal/live/service.go#Service"
  - "core/cmd/trellisd/pane.go#paneLiveConfig"
---

decided: live.Config.Node (core/internal/live/service.go, wired from fleetd Runtime.LiveNode in paneLiveConfig) is asked for the fleet node id and key each time the service signs, subscribes or replies, falling back to NodeID/NodeKey. Found by e2e009 S4 with the UI flow on: a minion that joins quarantined has no selfID when trellisd serve builds the live config, so it kept 'live: node signing key not configured' (503) after the owner approved it and no canvas frame ever left it. ruled out: restarting the minion's core after approval, or waiting for the join in runServe (a quarantined join can wait for days). watch out: never copy rt.LiveNode() into Config.NodeID at start only; any new live path must go through Service.self().
