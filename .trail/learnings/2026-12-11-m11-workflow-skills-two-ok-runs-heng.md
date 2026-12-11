---
title: "M11 workflow skills: two ok runs with the same steps make one candidate skill, counted in the projection"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_67e6adbc
cost: { minutes: 28, tokens: 311918 }
id: l-28c8df98
scope: repo
status: active
src: agent
touches:
  - aux/packages/memory/src/projection.ts
  - aux/packages/agent-runtime/src/background/jobs.ts
  - aux/packages/agent-runtime/src/background/jobs/workflow.ts
  - aux/packages/agent-runtime/src/workflow_job.test.ts
  - aux/packages/aux-node/src/background.ts
  - aux/packages/memory/src/db.ts
  - aux/packages/skills/src/usage.ts
  - aux/packages/aux-node/src/background.test.ts
  - aux/packages/memory/src/bg_jobs.test.ts
  - aux/packages/memory/src/sleep_jobs.test.ts
---

Decided: the step fingerprint is counted in the node.db projection, not by the job (memory/src/projection.ts recordWorkflowStep on tool_call -> derived table workflow_steps, foldWorkflow on the turn's first turn_outcome -> workflow_seen(fingerprint, first_turn, ok_runs, second_turn/agent/at)). Only result done with >= WORKFLOW_MIN_STEPS (3) steps counts; never the background agent. workflowStep = tool name + sorted arg names + the value of key args only (action/op/mode/kind/method/type/toolset, command -> its program), masked with aux-sdk normaliseErrorText; no raw value is stored (port of Hermes tool_guardrails.py ToolCallSignature). The daily kind workflow (DAILY_KINDS, BG_KIND_LAST after sleep, SCHEDULED_KINDS in aux-node background.ts) is machine-wide with dedupe_key = job_id (DAILY_RUN_KINDS), and workflowCandidates(db, jobId) gives the fingerprints whose SECOND ok run came after the previous workflow job (first job: 1 day, at most 7 days, 10 per run), so each fingerprint gets exactly one curation call ever. aux-node background.ts next() hands them as job.input.runs (BgJob.input). agent-runtime background/jobs/workflow.ts reads both runs with readTurn, ONE laneAsk call, runT1Gate, then skill create inside withWriteOrigin('workflow'); skills/src/usage.ts recordCreated(by workflow) starts state candidate (new SkillState) and the job sets it again after usageSettled. A second try skips a fingerprint whose skill has metadata.workflow_fingerprint. Ruled out: the job computing fingerprints itself (it cannot write node.db; a new bus method needs wire_services.ts/agents.ts/memory.ts, not owned); queueing the workflow job only on days with candidates (a busy-day heartbeat would report it stale on every quiet day). Watch out: (1) core gate.run/gate.report are PermAux (core api.go), so the background agent runs the T1 checks with localGatePort (lint defaults, no lint.json from core, no gate.report to core); a card owning aux-node wiring should add a bus gate method. (2) memory testdata FakeLedger.push drops turn_id, so the step buffer key falls back to session:<id> (workflowKey); core keeps turn_id. (3) the skill is created in env.skills (the background agent's own store, same as the review job's creates). (4) m11b must flip candidate -> kept/retired; the curator ignores candidate (it only moves active<->stale and archives agent/review).
