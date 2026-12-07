---
title: v1.0.12 source command skills take step inputs
author: Heng
date: 2026-12-07
branch: sf/trellis-harness/t_0c3cc12a
id: l-2d2bcb5c
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/replay.ts
  - aux/packages/mission/src/learn/skillfile.test.ts
  - aux/packages/mission/src/learn/skillfile.ts
  - aux/packages/mission/src/learn/source/make.test.ts
  - aux/packages/mission/src/learn/source/make.ts
  - aux/packages/mission/src/learn/tool_replay.test.ts
  - aux/packages/mission/src/learn/tool_way.ts
  - aux/packages/mission/src/plan/command_step.test.ts
  - aux/packages/mission/src/plan/command_step.ts
---

Decided: commandRow in aux/packages/mission/src/learn/source/make.ts declares data.inputs (required or populated params from the tool schema, top-level names with JSON-formatted examples for objects); replaySkill in aux/packages/mission/src/learn/replay.ts resolves tool.steps args via commandArgs from aux/packages/mission/src/plan/command_step.ts (which now also parses JSON object strings in coerce when learned is an object) when o.inputs is non-empty, using saved test args only as defaults; toolStepWords in tool_way.ts formats object args with JSON.stringify instead of String(v); skillfile.ts uses 'Read from the app'\''s code' for made_by=source. Ruled out: dotted input names in data.inputs (would fail missingInputs in turn.ts). Reuse: reused Kheira command_step.ts commandArgs (which already ports Hermes tools/arg_coercion.py); searched hermes-agent tools/skill*.py, agent/skill*.py and pi-*/dist (nothing there fits because replayable app skills with tool inputs are Kheira-specific per reuse audit row 2).
