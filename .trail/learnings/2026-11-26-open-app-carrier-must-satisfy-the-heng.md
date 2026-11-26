---
title: Open app carrier must satisfy the core terminal.run schema
author: Heng
date: 2026-11-26
branch: main
id: l-acda0fd9
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_ui_overlord.ts
---

decided: the Open app request rides fleet kind terminal.run, and the core validates every fleet payload against core/internal/fleet/schema/payloads/terminal.run.json (request_id, command, approved_by all required), so openAppCarrier adds command (marker open_app/close_app, never run: wire_ui_minion.ts hands open_app/close_app to the open-app handler before any terminal handler) and approved_by human:<login>. ruled out: a new fleet kind (the kinds are a closed set). watch out: the wire test used a fake core that skipped schema validation, so the first live Open app answered 504 E_UNAVAILABLE missing required command; the test now checks the schema required list against the sent payload.
