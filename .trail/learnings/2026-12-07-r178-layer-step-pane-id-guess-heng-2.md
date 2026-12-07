---
title: "R178 layer step, pane id guess, agent show command"
author: Heng
date: 2026-12-07
branch: v1018-r178
id: l-26a48426
scope: repo
status: active
replaces: l-6508c9b1
src: agent
touches:
  - "aux/packages/mission/src/runner/step_check.ts#layerRows"
  - "aux/packages/tools/src/pane.ts#guessPane"
  - "aux/packages/mission/src/plan/command_ops.ts#commandOps"
  - aux/packages/aux-node/src/wire_learn.ts
---

Decided: a turn-on/off layer step's subject is its layer's own state row, found by what the layer shows: step_check.ts layerRows maps words to kinds (LAYER_KINDS: aircraft = flight = plane; vessel = ship) and needs one kind word in common; 'live' and other LAYER_WEAK words never tie a row alone (Live Vessels is not the aircraft layer). subjectRows tries it first for a wantedState step (after a quoted done-when phrase), so lenientVerdict accepts 'Live Flights: ON/FALLBACK/STALE' for 'live aircraft are showing on the map'; failureOf uses the union of layer rows and the old subject rows, so an OFF or error in either still refuses. Cause (Changi v1.0.17 step 3, planner journal + node.db): that done-when shared only 'live' with the row (plain words need 2) and the only name was 'Changi' (where, not what); saidNotDone was not involved (all answers ended 'Step done: yes'). Ruled out: confirming the layer row in run.ts check() outside lenientVerdict: it bypassed StepPort.confirm (final, R158 tests) and dropped the R159 'lenient' mark (8 mission + 2 aux-node tests broke). Decided: tools pane.ts onPane/guessPane: pane_snapshot and pane_act take a missing or not-open pane_id (schema optional) and, only after the host says 'no open pane', use the one open pane whose id starts/ends like it or shares 6+ first chars (01M9965BQ for p-01M9965BJK9P7AK4GCHF0RNWKQ), else ctx.mission.pane_id, else the only open pane, and say which; several panes and no hint stay an error. run_skill left strict (a value import from pane.ts would be a cycle). Decided: command_ops.ts commandOps.call opens a show command's view link (showCommandName + viewAddress, reads only) through the show port (wire_learn: commandPane + wiring.showAddress, the call's pane), like createCommandWay.direct show:true; data reads are never opened.
