---
title: "R154 runner uncover only before the task's first page action; never in a dialog with a field"
author: Heng
date: 2026-12-07
branch: v1013-r154
id: l-82f867e2
scope: repo
status: active
replaces: l-f3d16b6a
src: agent
touches:
  - aux/packages/mission/src/runner/run.ts
---

F8 (review): PageStep uncover (mission/src/runner/run.ts #tryStep) ran before the first AGENT turn of a task, i.e. after a skill/direct way of this or an earlier step had already worked the pane, so it closed dialogs the mission itself opened (a compose draft, the Rename dialog this step's skill opened); the 'mine' guard (step text contains the dialog heading) misses ordinary wording. Now: uncover only when tried has no skill/direct, not agentOnly, no again (retry), run.stepResults is empty (no earlier step of the task), missionResumeStep===1 (not a Continue task), and once per mission+pane (#uncovered keyed mission:pane, pruned in endMission). aux-node/src/cover_probe.ts facts() counts editable fields (input except button/checkbox/radio/hidden, textarea, select, contenteditable, role textbox/combobox/searchbox) and filled; learn/blocker.ts safeControls refuses any cover with fields>0 (note to the agent instead), and DECISION now has sign in / log in / password; the cleared names go into coverTold so the agent is told what was closed and can reopen it. A tour with no field is still closed with Skip. Ruled out: widening 'mine' wording matching (cannot cover every phrasing); closing on every agent step. Watch out: safeControls is shared with the skill replay (replay's covers with a field are now handed over too, which is the safe direction); a first-run tour with an email-signup field is left alone and noted.
