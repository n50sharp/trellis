---
title: correlator gets objective via optional mission dep
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_9e699407
cost: { minutes: 1, tokens: 32945 }
id: l-49ff8f6f
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/trust/correlate.ts
---

createCorrelator takes optional mission(mission_id)->{objective,interests}; turn() puts both in the prompt. T164 wiring (wire_trust_overlord.ts) must pass it; recent() stays events only. In aux/packages/mission/src/trust/correlate.ts.
