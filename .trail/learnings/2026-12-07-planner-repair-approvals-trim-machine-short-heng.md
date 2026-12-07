---
title: "Planner repair, approvals trim, machine short names and mission-page plan steps (v1.0.12 review follow-ups)"
author: Heng
date: 2026-12-07
branch: sf/trellis-harness/t_7994ec2f
cost: { minutes: 15, tokens: 121906 }
id: l-3ce4a1b2
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/approvals.ts
  - aux/packages/mission/src/assist/review_trim_repro.test.ts
  - aux/packages/mission/src/plan/review_keep_skills_repro.test.ts
  - aux/packages/mission/src/plan/turn.ts
---

Decided: keepFirstSkills (mission/src/plan/turn.ts) gives a repaired step a first-answer skill only when the step words are identical, else the first-answer skill whose name fits the step words best (fitScore, the R140 check), each first-answer skill used once; no fit keeps the repair's direct. Ruled out the positional fallback rows[i]: a repair that reorders or rewords steps swapped skills between steps (repro rv-plan-reach review_keep_skills_repro). Approvals trim (mission/src/assist/approvals.ts createChatApprovals trim) only drops CLOSED cards: oldest closed non-plan first, then oldest closed plan; a pending card is never dropped, so the list can stay over max while every card is pending (they expire at the 15 min limit). namedOnlineMinions (turn.ts): a prefix-stripped short name that is a plain word (web from trellis-m-web) only counts after 'on'/'on the'/'machine'; a short name with a digit or hyphen (effibit01) and every registered name (n.name, aliases, e.g. host NGOM-RYZEN5800X, or a registry name 'ryzen') count anywhere. Watch out: my first try applied the rule to all names and broke plan.test.ts R48 'Compare ryzen and effibit01' (ryzen is a full registered name); isMachine/pinnedMinions are unchanged (an owner pick is explicit). Mission page plan (R147): plan_words.ts planStepDetail is the single source of the per-step words (planStepLines uses it); kanban/project.ts reads steps_meta from the task_assigned body (written by plan/fanout.ts) into KanbanCard.steps; static/kanban.mjs planSteps renders them (no new CSS: kanban.css not owned, reuses kanban-step/kanban-progress classes). A task with no steps_meta shows no list. Reuse: Hermes tools/approval.py _denial_tally LRU idea (idle entries evicted first) for trim; nothing in Hermes or pi fits skill-to-step matching or machine naming, Kheira's own fitScore/machineNames reused.
