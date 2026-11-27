---
title: Canvas input needs ?lease_id query
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_8541f505
cost: { minutes: 1, tokens: 68067 }
id: l-85345561
scope: repo
status: active
src: agent
touches:
  - aux/packages/canvas/static/app.mjs
  - core/internal/fleetd/canvas.go
---

sendInputBatch (aux/packages/canvas/static/app.mjs) must POST /input?lease_id=<id>: core canvasState.input (core/internal/fleetd/canvas.go) reads lease_id ONLY from the query, body lease_id is ignored, so a missing query gave 409 E_CONFLICT and every human click/key was silently refused after Take over. The page also ignored non-2xx; it now shows 'Input refused: ...' in lease-feedback (max 1/s) and calls refreshPanes on E_CONFLICT. Watch out: tests that call the API directly never caught this; static-page.test.ts now asserts the query and the refusal text.
