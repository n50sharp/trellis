---
title: "sprint 15 UI flow kit: facts the cards rely on"
author: Heng
date: 2026-11-25
branch: main
id: l-31feffec
scope: repo
status: active
src: agent
---

decided: Setting-up on the stage bar is mission state draft or planned, because aux-node/src/missions.ts createMission fires planMission at create and plan/fanout.ts planEdit only edits a planned mission, so sub objectives seed the plan through the planner prompt, never by appending steps at create. Watch out: policy/default.cedar permit-agent-core-net lets agents reach only api.anthropic.com, api.openai.com and *.trellis.internal, so the Nous host is refused until T193 adds the provider hosts; egress.toml is read once (serve_egress.go), T193 adds a reload; ledger.append does not redact event payloads (only logs and flight recorder do), so T192 redacts terminal_* payloads; mission package tests only glob src/**/*.test.ts, so every static page test needs a src/ui shim; /canvas/?pane= is built by chat.mjs canvasHref but never parsed by canvas app.mjs (T207). Ruled out: keeping member state in aux (derive it from labelled invites + registry) and an interactive pty terminal (one approved command, one answer).
