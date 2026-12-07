---
title: "R179 owner pick way, card text in the step check, view-only show, unknown args"
author: Heng
date: 2026-12-07
branch: v1019-r179
id: l-2cbf5fbb
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/plan/owner_style.ts#ownerPickWay"
  - "aux/packages/mission/src/plan/command_step.ts#viewOnlyAddress"
  - "aux/packages/mission/src/plan/command_step.ts#commandArgs"
  - "aux/packages/mission/src/runner/step_check.ts#pickShown"
  - "aux/packages/mission/src/runner/positions.ts#panelLines"
  - aux/packages/mission/src/learn/service.ts
  - aux/packages/aux-node/src/wire_learn.ts
---

Decided (owner 8 Dec 07:25: pick from the app's live data, choose one callsign, select/track it): owner_style.ts ownerPickWay gives a find/pick/select once step with no way (none, 'agent', 'direct') the app's read command that lists that kind of thing around a place (kinds.ts kindsIn: aircraft = flight = plane; takes lat+lon or place; no id input; never a show command) with the plan's coordinates (a hint's *.lat/*.lon, else known_places), only when the app also has a show command; a later 'that same' watch with no way gets the id-taking track/info command with inputs {} (commandArgs fills icao24/callsign from the pick's record; dropOrphanCommands keeps it because the pick step runs a command). A step the planner already hinted keeps its hint. The prompt's R171/R176 lines were rewritten to say this rule comes first (tests r171/r176 match the kept phrases). Decided: createCommandWay showAnswer now opens the SHOW command's own view link (before only the agent's app_op did, R178), and a pick whose show failed returns done + picked without confirmed (picked stops isPlaceStep from confirming it by the map). Decided: a show link only changes the view: viewOnlyAddress lays the link's hash settings over the pane's LIVE address (wire_learn liveAddress: Runtime.evaluate location.href, 1.5 s, else pane list / tab url; the pane list's currentUrl is NOT updated by the app's own hash changes) keeping keys the link lacks (GEV keeps layers in the hash: l=f&lo=...); same path+query so Page.navigate is same-document (D48). Decided: commandArgs drops args the learned shape lacks (top level and inside object args; place words place/bbox/lat/lon/radius_km and identity keys kept; empty learned shape = no schema, nothing dropped) and returns dropped; command_ops notes 'Left out area.lat2'. Decided: the step check reads the card: positions.ts panelLines turns page text into title/panel rows (no fence, no [eN] lines, no control names, no readouts; keep words first, then headings, max 60) and look(paneId, keep) takes pickWords(said). step_check.ts pickShown (in lenientVerdict after failureOf, after the R175 saidNotDone guard) confirms a select/pick step when a title/heading row names the callsign/id the agent gave, or a text line holds it plus other words; controls ('SIA246 46 km'), bare nearby-list lines and the address never; if the agent typed that name this step, a second fact of its answer (airline, SIN/DPS) must show too. Watch out: panel/title roles are deliberately NOT state roles or failure roles, and evidencePage keeps them only when they name the done-when subject: a busy page's text has most plain words somewhere, and confirmDoneWhen's 60% plain-word rule would otherwise confirm steps falsely.
