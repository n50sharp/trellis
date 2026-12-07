---
title: "R147/R148b: the plan in full words for the owner, and the approved plan stays in the chat"
author: Heng
date: 2026-12-07
branch: v1012-plan
id: l-01e4b14a
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/assist/approvals.ts#approvalText"
  - "aux/packages/mission/src/plan/fanout.ts#missionStart"
  - aux/packages/mission/static/assist-panel.mjs
---

Decided: one formatter, plan/plan_words.ts formatPlanDetail, for every place the owner reads a plan: the Agent Chat plan card (assist/approvals.ts formatPlanSummary just calls it) and the mission chat line missionStart now says once when a planned mission starts (sayPlan, via missions.say, machines named from fleet.status with the trellis-m- prefix dropped). Each step is a block: 'n. words', Machine, the Skill or App command with EVERY input in words ('@id' -> 'the id an earlier step found', pick -> choose by "..."), or 'No skill: the agent works the page itself, because ...' (chat-only and clean-up steps say why too), Goal when it differs, Done when, Repeats for a watch. Root cause of R148b: approvalText turned an approved plan card into one line ('Approved: Plan for X (n steps): Running now.'), and the 50-message cap evicted the oldest message, often the plan, once a mission's click approvals arrived. Now approved = 'Approved at hh:mm. Running now.' + the whole plan, trim() evicts non-plan messages first, and the panel's decidedText writes the same full text right after the click. Watch out: approvalText strips the summary's trailing full stop, so the plan's last line must not depend on one; Agent Chat (assist history) does not show mission_msg lines, so the mission-chat copy is not a duplicate there.
