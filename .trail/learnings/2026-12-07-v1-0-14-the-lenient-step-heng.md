---
title: "v1.0.14: the lenient step check refuses failure wording and the dropped-hint orphan is dropped"
author: Heng
date: 2026-12-07
branch: v1014-fix
id: l-1cf54599
scope: repo
status: active
replaces: l-82ab284b
src: agent
touches:
  - "aux/packages/mission/src/runner/step_check.ts#lenientVerdict"
  - "aux/packages/mission/src/plan/turn.ts#dropOrphanCommands"
  - "aux/packages/mission/src/plan/command_step.ts#readsEarlierAnswer"
  - aux/packages/mission/src/runner/run.ts
---

Decided (review t99bb8177): lenientVerdict (step_check.ts) no longer takes ordinary failure wording as proof. A negation/failure word in a state row's text (NEG_RE: not, no, never, failed, unable, could not, cannot, error...) is failure for a turn-on step and never shown evidence; 'no errors/problems/issues' is exempt. ERROR_ALERT_RE (plus 'no results') applies unanchored to state rows carrying the subject or the known place name; the anchored ERROR_RE stays for unrelated rows. For a turn-off step a switch/checkbox/menuitemcheckbox row ending [on] is failure whatever text rows say (control wins; refused only when no control row says [off]). With no known coordinates a position readout counts only if it differs from the readout before the step: run.ts keeps run.lastSeen (last readable check page) and run.stepStartPage (snapshot at step start) and passes it as lenientVerdict before; a repeated check inside one step does not compare with itself. Ruled out: a second page read before the action (cost), refusing any 'no' word without the no-errors exemption. Also R161: parsePlanReply and keepFirstSkills run dropOrphanCommands (turn.ts): a command hint that reads an earlier answer (readsEarlierAnswer, command_step.ts: an @field input, a blank identity input, or an identity input the skill takes and the hint omits) is dropped when no earlier step still runs a command, so the agent does that step from the page instead of failing 'needs icao24 and no earlier answer gave it' on every check. A literal identity value (icao24 given in the plan) is kept. Watch out: the verdict still never applies to chatOnlyStep or SENSITIVE_STEP_RE steps, and StepPort.confirm stays final. Tests: review_t99bb8177_r159_lenient_accepts_failure.test.ts, review_t99bb8177_r161_orphan_ref.test.ts, step_check_v1014.test.ts, r1014_orphan_ref.test.ts.
