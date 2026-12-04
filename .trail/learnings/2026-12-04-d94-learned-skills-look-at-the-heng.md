---
title: "D94 learned skills look at the screen first: open panel, switch already on"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_7e195b44
cost: { minutes: 4, tokens: 81846 }
id: l-d163a6c9
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/replay.ts
  - aux/packages/mission/src/learn/replay_state.test.ts
  - aux/packages/mission/src/learn/types.ts
---

DECIDED: replay.ts replaySkill now looks before each click. (a) openerCloser(): a plain named click whose next step is a different named click AND that has a later click on the same name+role (the closer) is an opener; if nextVisible() finds the next target (exact name, or a switch's end state) it skips the opener and, via skipClose, the closer (leaves the panel as found). (b) switchPlan()/showsEnd(): a switch is a target whose name ends in ON/OFF (switchLabels flips it: 'Live Flights: OFF' -> 'Live Flights: ON') or whose recorded target has on (LearnTarget.on, set by Recorder from PaneRef checked/pressed, passed through by wire_learn toView). End state already shown = step ok, note 'already on'; else click, then look up to 3 times for the end state, failing in plain words if the start label is still there. (c) 'not found' message keeps its 'Step N: X not found' start and now adds 'The screen showed: ...' (screenWords). Old skills need no re-record: the name pattern alone drives it. RULED OUT: skipping any click whose next target is visible (breaks 'Help then Save' flows, so a closer must exist); hard-coding God's Eye View. WATCH OUT: the pane driver snapshot has checked/expanded but no pressed, so aria-pressed only works once the driver reports it (checked works now); wire_learn toView only forwards boolean checked. Unproven live (no access to effibit01).
