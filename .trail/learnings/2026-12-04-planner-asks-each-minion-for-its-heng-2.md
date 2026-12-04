---
title: Planner asks each minion for its skills over its own read-only command
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_3193063f
cost: { minutes: 4, tokens: 60452 }
id: l-73e09035
scope: repo
status: active
replaces: l-4ca605ac
src: agent
---

Decided: the overlord's planner (missions.ts planDeps.appAbilities) gets another machine's learned skills with a read-only ask of its own: fleet.send terminal.run {command:'skills_op', skills_op:{app}} answered by terminal.out {skills_result:{skills,features}}. Code: plan/skills_remote.ts (createSkillsRemote / createSkillsMinion / isSkillsOp), the overlord end in wire_ui_overlord.ts (terminal.out routes skills_result; the handle's askSkills), the minion end in wire_ui_minion.ts (terminal.run: skills_op is answered from nodeLearnSkillCard and never run as a command; UiMinionDeps.skillCard is the test seam). missions.ts binds the handle late (uiAskSkills) because planDeps is built before wireUiOverlord; ctx.minionSkills stays a test override. Planning: parse.ts passes mission_id to appAbilities; collectAppAbilities asks each machine and app once per run (memo) and calls onSilent for a machine that answered for none of its apps, which posts ONE plain line in the mission chat ('I could not ask <name> what it has learned (it did not answer), so I planned this without its saved skills.'); planning never waits longer than abilitiesTimeoutMs (default 3.5 s, MissionsContext) and a failing machine adds no card. Ruled out: borrowing the clean-up carrier (cleanup_op op skills) - it worked without touching the wires but mixed two features and an older minion answers an unknown op with an error; the minion page's /mission/api/learn/skills HTTP route (the overlord has no address or login for it); a new fleet kind (the core's kinds are a closed set). Watch out: a silent machine delays planning by the timeout, so tests that plan with an online fake minion that never answers (r112c_plan_approval.test.ts) set abilitiesTimeoutMs small; a minion from before this change does not know skills_op and would hand the marker command 'skills_op' to its terminal handler (a refused or failed command, no answer), so the overlord times out and names that machine in the note: update minions with the overlord. Tests: missions_abilities.test.ts boots startMissions with the real wireUiOverlord and wireUiMinion linked by a fake fleet (answering minion, silent minion); plan/skills_remote.test.ts; plan/abilities.test.ts.
