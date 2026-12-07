---
title: The planner keeps a per-app lesson journal from every mission step and uses it to plan and to check (R158)
author: Heng
date: 2026-12-07
branch: sf/trellis-harness/t_99bb8177
cost: { minutes: 22, tokens: 374880 }
id: l-d264a719
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/missions_r158_planner.test.ts
  - aux/packages/mission/src/learn/learn_r158.static.test.ts
  - aux/packages/mission/src/learn/r158_changi.test-util.ts
  - aux/packages/mission/src/learn/r158_delete_all_planner.test.ts
  - aux/packages/mission/src/learn/r158_plan_journal.test.ts
  - aux/packages/mission/src/plan/r158_planner_lessons.test.ts
  - aux/packages/mission/src/runner/r158_step_try.test.ts
  - aux/packages/mission/static/learn_r158.test.mjs
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/mission/src/learn/plan_journal.ts
---

Decided: mission/src/learn/plan_journal.ts holds the planner skill per app on the overlord at <stateDir>/planner/plan-<app>/{SKILL.md, references/journal.json} (PlanJournalStore), deliberately OUTSIDE the skills folder, so learn/delete_all.ts, sharing and the curator never touch it; only PlanJournalStore.remove/accept/clear (clear needs the words 'delete all planner lessons') change it. The runner (runner/run.ts #runSteps) sends step_try on the chat line of every once-step end (confirmed, doubt, refused on the pause question, skipped), with the way (plan_journal_words.ts wayOfStep: command+inputs / skill / agent), done_when, outcome and pageLinesFor page lines. The overlord (aux-node/src/missions.ts startOverlord) records it from selfProgress (its own n-local minion) and from the fleet task.progress envelope (a remote minion like effibit01); a minion that sends no step_try is read from its step results (stepTriesFromResults, only on the persist path, never on ledger replay; stepTryHeard stops double counting). Lessons: way (worked/failed per goal via sameGoal; a way that worked then fails DROP_AFTER=2 times in a row moves to journal.dropped), words (done_when words the page lacked, missingWords, plus what it showed; sure after 2 refusals, the agent saying 'Step done: yes' or 'never shows', or acceptance by Skip / doubt / owner 'This was done'), note (first-run overlay). Use: parse.ts missionPlan fills PlanContext.planner_lessons via PlanToolDeps.plannerLessons; turn.ts lessonLines goes into planningPrompt and repairPrompt, lessonIssues is prepended in planQuality (runs even when no skills are listed); fanout.ts startMission puts accepted words lessons as steps_meta done_shows (FanoutDeps.learnedShows) and runner check() accepts learnedShown(spec.done_shows, page). Owner UI: static/learn.mjs 'Planner lessons' (GET/POST /mission/api/planner/lessons[/delete|/accept|/clear], learn/plan_journal_http.ts, answered first in the overlord http()). Ruled out: storing it as a skill in the SkillStore like explore-<app> (delete-all and sharing would act on it); parsing the pause question text from the chat (step_try is structured, and the fleet schema allows extra payload fields; consume.ts strips them before the ledger, so the journal is its own persisted file); counting a refusal against the way when the owner then pressed Skip (that refusal was the check's words: the failure is undone). Watch out: LearnedShows/learnedShowsOf live in runner/steps.ts and plan_journal_words.ts only re-exports them, to avoid an import cycle (plan_journal_words imports wordsOf from steps.ts); the runner imports only plan_journal_words.ts, never plan_journal.ts (fs, store). pageLinesFor must keep a line with a number next to a done-when word ('76 aircraft') or the learned FALLBACK state loses its count. lineMatches treats a non-position number as 'any number' (counts change), positions within 0.1. Reuse: hermes agent/background_review.py lesson rules, agent/learning_mutations.py delete by fingerprint id, Kheira learn/explore_skill.ts journal shape; pi nothing.
