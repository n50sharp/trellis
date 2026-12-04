---
title: "D94 learned skills look first, keep a goal, and hand over to the agent"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_7e195b44
cost: { minutes: 23, tokens: 63923 }
id: l-6b899dec
scope: repo
status: active
replaces: l-d163a6c9
src: agent
---

DECIDED: replay.ts replaySkill looks at the page structure (role, name, checked/pressed from pane_snapshot refs; never pixels) before each click. (a) openerCloser()/nextVisible(): a named click followed by a different named click, with a later click on the same name+role (the closer), is an opener; if the next target (or a switch's end state) is already visible the opener and its closer are skipped. (b) goal.ts switchLabels/switchPlan: a name ending ON/OFF flips ('Live Flights: OFF' -> 'Live Flights: ON'), or LearnTarget.on (Recorder, from PaneRef checked/pressed, forwarded by wire_learn toView). End state already shown = ok, 'already on'; else click and look up to 3 times for the end state. (c) NEW: LearnedSkillData.goal {text, end{name,label,state}} is derived at record time by deriveGoal() (LearnService.saveSteps) from the LAST switch step and written into SKILL.md (Goal / End state lines) and the JSON block; renamePatches follows the rename. Old skills get a goal derived at replay. ReplayResult.confirmed is the end state the run SAW (set at the switch step, since a closer may hide it later) and the done message ends 'Confirmed: ...'. (d) NEW status needs_agent (was failed) when a step cannot be matched (target missing, or a switch still in its start state after the click): result carries goal, end_state, failed_step and page (role "name" list) and the message says to finish with pane_snapshot/pane_act and report whether the end state is confirmed. POST /mission/api/learn/run returns it as is; wire_learn toSkillRunResult maps it to a failed run_skill whose message is the hand-over (act.ts SkillRunResult only knows done/failed/needs_input). RULED OUT: skipping any click whose next target is visible (breaks 'Help then Save'); looking at pixels. WATCH OUT: not in owns and unchanged: pane/src/controller/act.ts (SkillRunResult has no needs_agent) and tools/src/run_skill.ts (its description does not yet mention the hand-over, so the agent learns of it from the failure message only); pane driver snapshot has checked but not pressed. Unproven live (no access to effibit01).
