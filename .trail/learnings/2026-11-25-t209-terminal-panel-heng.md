---
title: T209 terminal panel
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_f18a4974
id: l-85c3d7dd
scope: repo
status: active
src: agent
---

Implemented mountTerminal in aux/packages/mission/static/terminal.mjs with terminal.css using ember.css tokens and textContent-only rendering. Enter posts POST /mission/api/terminal without executing; Run/Cancel post /decide once via inFlightDecisions guard; output is clipped to 32 KiB UTF-8 with a cut note; stop state disables input with Stopped line; GET /mission/api/terminal + SSE terminal event + sample fixture fallback on backend failure.
