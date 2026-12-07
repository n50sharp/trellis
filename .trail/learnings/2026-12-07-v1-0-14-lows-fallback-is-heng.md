---
title: "v1.0.14 lows: FALLBACK is working, a negation counts only before the state word, a control [on] wins"
author: Heng
date: 2026-12-07
branch: v1014-lows
id: l-daa87838
scope: repo
status: active
replaces: l-1cf54599
src: agent
touches:
  - "aux/packages/mission/src/runner/step_check.ts#lenientVerdict"
  - "aux/packages/mission/src/plan/command_step.ts#readsEarlierAnswer"
  - aux/packages/mission/src/runner/run.ts
---

Decided (review t99bb8177 re-check A-E, owner rule 'Fallback is still working not no live feed'): in step_check.ts the negation test is no longer 'any not/no/error word in the state text' (that refused 'ON (live feed, not limited)' and 'FALLBACK (no live feed)'). negated() is now NEG_ON_RE: a negation just before the ON word (not/never/failed to/unable to/could not/cannot + up to 2 words + on/enabled/active/live), NEG_OFF_RE for a turn-off step; error words in a subject/place row go through errorIn(), which strips 'no error(s)/problem(s)/issue(s)' first (singular 'no error' was refused). For a turn-on step a switch/checkbox row ending [on] wins over a negated side note. FALLBACK (FALLBACK_RE) with any words after it is a working ON state, with or without an aircraft count: its rows skip the error and negation checks and shownOf accepts it; backup/limited still need a count. The two R159 tests that required a count for FALLBACK were changed to the owner rule. readsEarlierAnswer (command_step.ts) returns false when any identity input has a literal value, as commandArgs skips the other identity keys (namedOne). run.ts sets run.stepStartPage only in the fresh-step branch (stuck?.step !== spec.n), not on the owner's Retry, so a map the refused tries already moved is not called unmoved. Watch out: learn/ learnedShown (the planner journal's learned state) still wants a count for FALLBACK; that is a separate check and was left alone. Tests: review_t99bb8177_v1014_recheck.test.ts, step_check_v1014.test.ts, r1014_orphan_ref.test.ts, r159_fast_lenient_check.test.ts.
