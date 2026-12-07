---
title: "R170: the owner's plan change never reached the planner: it reads the objective, not the text"
author: Heng
date: 2026-12-07
branch: v1015-r170
id: l-a8a38547
scope: repo
status: active
src: agent
---

Cause: the Change handler (aux-node missions.ts) appends 'Owner change: <words>' to mission.text, but missionPlan (plan/parse.ts) gives the planner m.objective ?? m.text, and an objective set by intake wins, so the planner never saw the change and the re-plan came back with the old step 2 plus its Type-skill hint (Test M2, v1.0.14). Choice, in plan/owner_change.ts: ownerChangesOf(text) feeds ctx.owner_changes; planningPrompt and repairPrompt say them FIRST ('The owner changed the plan; these override everything else'); applyOwnerChanges runs after keepFirstSkills in planMission: the step 'Step N: ...' takes the owner's words and keeps a skill only if namedByOwner (skill name in the words, or a short phrase inside the name). The plan card starts 'Changed as you asked: ...' (PlanApprovalInput.changes, formatPlanSummary; approvalText takes its title from the 'Plan for' line). Ruled out: fixing only the prompt, because lessons and keepFirstSkills re-add hints after parsing, so code must also strip them; guessing a step for a change with no number or 'after/before step N' (left to the prompt, no code guess). Watch out: ownerChangesOf splits on the 'Owner change:' marker, so keep that text format; a step number past the last step is left to the prompt; Agent Chat messages typed before approval do not go through this path.
