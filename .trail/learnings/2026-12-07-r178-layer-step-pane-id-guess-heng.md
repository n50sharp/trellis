---
title: "R178 layer step, pane id guess, agent show command"
author: Heng
date: 2026-12-07
branch: v1018-r178
id: l-6508c9b1
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/runner/step_check.ts#layerRows"
  - "aux/packages/mission/src/runner/step_check.ts#layerStateShown"
  - aux/packages/mission/src/runner/run.ts
  - "aux/packages/tools/src/pane.ts#guessPane"
  - "aux/packages/mission/src/plan/command_ops.ts#commandOps"
  - aux/packages/aux-node/src/wire_learn.ts
---

Decided: a turn-on/off layer step is judged by the layer's own state row, found by what the layer shows, not by the done-when's exact words. step_check.ts layerRows maps words to kinds (LAYER_KINDS: aircraft = flight = plane; vessel = ship ...) and needs one kind word in common; 'live' and other LAYER_WEAK words alone never tie a row (Live Vessels is not the aircraft layer). subjectRows tries layerRows first for a wantedState step (after a quoted done-when phrase); failureOf takes the union of layer rows and the old subject rows, so an OFF or error in either still refuses. run.ts check() confirms with layerStateShown AFTER the R175 saidNotDone guard: an agent that says it could not is never confirmed by the row. Cause it fixes (Changi v1.0.17 step 3, planner journal + node.db): done-when 'live aircraft are showing on the map around the airport' vs button 'Live Flights: ON' shared only 'live' (plain words need 2) and the only name was 'Changi' (where, not what), so lenientVerdict found no evidence; saidNotDone was NOT involved (all three answers ended 'Step done: yes'; 'should be showing', 'source has just dropped', 'didn't answer in time' are not 'could not'). STATE_BUTTON_RE also takes the dotted form 'Live Flights · 11.6K · ON'. Watch out: a step word that is also a layer name (airport vs an 'Airports: OFF' row) can tie that row too; the best score wins, so the named kind still beats it. Decided: tools pane.ts onPane/guessPane: pane_snapshot and pane_act accept a missing or wrong pane_id (schema pane_id now optional) and, only after the host says 'no open pane', use the one open pane whose id starts/ends like it or shares 6+ first characters (the agent cut p-01M9965BJK9P7AK4GCHF0RNWKQ to 01M9965BQ), else ctx.mission.pane_id, else the only open pane; the result names the pane used. No guess with several panes and no hint (still an error). run_skill and pane_lease left strict (run_skill.ts would need a value import from pane.ts: import cycle). Decided: command_ops.ts commandOps.call opens a SHOW command's view link (showCommandName + viewAddress, read commands only) through the new show port (wire_learn: commandPane + wiring.showAddress, same pane as the call), like createCommandWay.direct show:true; data reads (Aircraft in area) are never opened by the agent path.
