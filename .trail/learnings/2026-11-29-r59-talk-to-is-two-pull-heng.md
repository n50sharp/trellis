---
title: "R59 Talk to is two pull-downs, R57 naming rules kept"
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_00500281
cost: { minutes: 3, tokens: 78783 }
id: l-82e60d19
scope: repo
status: active
replaces: l-0ed1a716
src: agent
touches:
  - aux/packages/mission/src/kanban/fakedom.ts
  - aux/packages/mission/static/assist-panel.css
  - aux/packages/mission/static/assist-panel.test.mjs
---

Decided: R59 replaced the R57 grouped list (optionRow/group in assist-panel.mjs drawTalk) with two native selects in .assist-talk: Agent (.at-agent: Chat helper, Mission agent (recommended), Machine agent, optgroup Task agents) and Machine (.at-machine, disabled and '-' unless Agent = Machine agent; offline machines are disabled '<name> (offline)' options). Option values: helper, mission, machine, task:<to>; machine option value is the target 'to'. machineMode flag (reset in pickTalk) keeps Agent on Machine agent before a machine is picked; picking Agent=Machine agent first resets talkTo to the helper. Still true from R57: friendly names never show a raw n_ id (id only in title=), assist.ts friendlyMachineName, offlineTargets and GET assist/talk {targets, offline}, banner with Switch to helper, handleOf @mentions, minion page (no mission, no targets) shows one 'Chat helper ✓' pill and no selects. Ruled out: keeping .at-opt/.at-group CSS (unused, removed). Watch out: fake DOM selects are plain props; tests set sel.value then dispatch('change') (chooseAgent/chooseMachine helpers); task-agent option text is name + state only, task title is the title= tooltip.
