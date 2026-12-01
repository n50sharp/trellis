---
title: "R87 cap line: one plain sentence on a task blocked by a cap, step from Step N notes"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_762731f2
cost: { minutes: 1, tokens: 2095 }
id: l-cd17b820
scope: repo
status: active
src: agent
---

Decided: runner/cap_text.ts capText() builds the one plain line (wall_cap 'Ran out of time on step N of M (step text, 80 chars) after X minutes', turn/tool/token cap, agent_crash/error); run.ts #runMission puts it in run.detail and the sender adds numeric step and steps to task.blocked. The step comes from the agent: turnTextFor asks it to start each progress note with 'Step N:', io.step keeps the highest N from AgentStep.summary (stepFromSummary), none seen means step 1, clamped to M. The minutes for wall_cap are the wall_s the turn was given (not elapsed), so the line says the limit actually hit. Chat (chat/project.ts task_blocked), alert reason (chat/alerts.ts) and kanban (block_detail in kanban/project.ts, kanban.mjs shows it as a kanban-block paragraph) all go through capDetail(reason, detail), which only returns the detail for cap/error reasons. Ruled out: using detail for every block reason, because capability_gap already carries its need in detail and its text stays 'blocked: capability_gap (need)'; counting tool batches as the step (progressLine's 'step n' is a tool-batch counter, not the owner's step). Watch out: the owner's clean-up step is excluded from M (cleanup_last); a task with no steps list is step 1 of 1 and names the instruction; kanban.css is not touched, the line reuses kanban-progress styling.
