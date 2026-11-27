---
title: Assist turn falls back to overlord when the assist agent has no core account
author: Heng
date: 2026-11-27
branch: fix/d4
id: l-2b03367c
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_turns.test.ts
  - aux/packages/aux-node/src/wire_turns.ts
---

Decided: overlordRunTurn (aux-node/src/wire_turns.ts) tries the overlord-assist profile, and on a core 'proc: agent ... does not exist' error runs the same turn on the preferred/overlord agent with the same session id, then stops asking for the missing agent. Why: on ryzen (v0.10.2, D4) agent.list names the overlord-assist profile file but the core never got an account for it, so every Agent Chat message failed. Watch out: the real fix is creating the core account for overlord-assist at setup; until then chat uses the planner's persona.
