---
title: "R171: the planner writes the owner's kind of plan"
author: Heng
date: 2026-12-07
branch: v1015-r171
id: l-ca8716f9
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/mission/src/learn/plan_journal.ts
  - aux/packages/mission/src/learn/plan_journal_words.ts
  - aux/packages/mission/src/plan/owner_change.ts
  - aux/packages/mission/src/plan/parse.ts
  - aux/packages/mission/src/plan/r140_plan.test.ts
  - aux/packages/mission/src/plan/turn.ts
---

Decided: the planner's answer is checked in plan/owner_style.ts (ownerStyleSteps in parsePlanReply, ownerStyleHints again after keepFirstSkills): a later part of a step that came from the hinted page skill's name (2+ words of the skill name, almost none of the objective/owner words) is cut with its hint; a skill whose own words say it types/fills without submitting never stays on a place/search/show/type step; a reads-only command with no view words (show/view/fly/zoom/display/focus/select/open) is dropped from show/zoom/turn-on and select steps, and on a find/pick step the step gets ' and show it selected on the app's screen'. A skill or command the owner named (owner_changes or owner_notes, namedByOwner) is never removed. Step count and order never change in code (whole-step drops were ruled out: 'Turn the Live Flights layer on' shares nothing with the Changi objective but is needed). Owner Agent Chat instructions for a mission are read from assist.json sessions assist-<screen>-<mission id>[-8hex] (ownerChatNotes: questions, /commands, side notes, one-word lines left out) into PlanContext.owner_notes, said in the R170 top block (ownerChangeLines), and kept as 'owner' planner lessons (PlanJournalStore.rememberOwner) that rank first and get their own prompt heading above the learned lessons. Watch out: a skill 'worked' lesson on a place goal before R171 has no 'checked' count, so trustedWorked() is 0: lessonText calls it not proof and lessonLines gives no [way_hint]; recordTry adds checked only for skill ways on PLACE_GOAL goals. ownerStyleLines() are always in the planning prompt; the commandLines tracking line no longer says 'first a step that finds it with a command'.
