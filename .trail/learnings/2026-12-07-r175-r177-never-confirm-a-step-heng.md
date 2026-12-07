---
title: "R175/R177: never confirm a step the agent says it could not do; the place check reads the map readout"
author: Heng
date: 2026-12-07
branch: v1017-r175
id: l-d1a29e44
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/runner/step_check.ts#saidNotDone"
  - "aux/packages/mission/src/runner/step_check.ts#evidencePage"
  - "aux/packages/mission/src/runner/step_check.ts#nothingChosen"
  - aux/packages/mission/src/runner/run.ts
  - "aux/packages/mission/src/runner/positions.ts#positionsOf"
  - "aux/packages/mission/src/runner/known_places.ts#knownPlaceIn"
  - "aux/packages/mission/src/learn/service.ts#look"
  - "aux/packages/pane/src/controller/act.ts#placeholderNavigateRefusal"
  - aux/packages/aux-node/src/browser_ext.ts
---

Decided (R175, owner rule 'never fabricate', now in code): run.ts check() returns not confirmed when saidNotDone(said) (step_check.ts): the last 'Step done:' says no, or the answer's first line (speaker prefix like 'overlord:' cut, split at sentence end or a dash) says could not / couldn't / cannot / can't / unable / failed to / not confirmed / nothing to select / no X readable, unless that line also says 'so I' / 'instead' (a side note before the real outcome); with no 'Step done: yes' any first-person 'I couldn't' anywhere counts. The same guard is on lenientVerdict, the 'confirmed with doubt' path and the chat-only postedOnly path. Evidence: evidencePage drops control rows (button, link, combobox, textbox, option, menuitem...) that do not name the done-when's names/quoted phrases or two of its plain words, and any control whose label contains text the agent typed in this try (run.typedNow, filled from AgentStep.action 'typed "..."' in #stepTurn); state buttons ('Live Flights: ON') and [on]/[off] rows are always kept. subjectRows now falls through name groups that match no state row to the plain words, so a layer step whose only capitalised word is the place ('around Changi') still finds 'Live Flights: ON'. A moved map (shownOf 'map shows a position') is never evidence for a select/pick/watch/follow/track step (ACTS_ON_MAP_RE). nothingChosen + nothingChosenQuestion: a watch whose words follow 'that same X' / 'it' does not start when the latest earlier choosing step (pick/select/choose/identify/find) was skipped or not confirmed in this run; Retry jumps back to that step (its results spliced), Skip skips the watch, no answer blocks. Left alone: a resumed task without the chooser in results, and a watch with no choosing step before it (it picks its own target; the R166 and command-watch tests are such plans). Decided (R177): the step check's look had only named refs, so GEV's HUD text ('NORMAL METRO SECTOR 1.35N 104.00E', DMS line) never reached it; PaneView.text now carries the driver snapshot text (wire_learn toView, add-on view) and LearnService.look adds up to 4 'text "..."' readout lines (positions.ts readoutLines) after the address. positions.ts is a leaf module (no imports) so learn/service.ts can use it without pulling the runner. placeOfStep uses known_places.ts (well-known airports/cities, most specific name wins) only for a step that moves the map (movesMapTo: in view/zoom/fly/centre/go to, no select/pick/watch); plan places from command inputs still come first. placeholderNavigateRefusal (pane act.ts stepRun, also aux-node browser_ext add-on act) refuses navigate to a .invalid host or a host label containing 'placeholder' (code placeholder_address); .example/.test stay allowed (tests use them; pane controller.test's token-in-path navigate moved from blocked.invalid to blocked.test). A not-confirmed check still describes the whole page (confirmDoneWhen on all rows); only the confirmation uses evidencePage. Ruled out: a gazetteer for every step (step 4 'pick an aircraft leaving Changi' would be accepted because the map is at Changi); refusing any 'could not' anywhere in a done answer (step 3 said 'the listed ones could not be called here, so I did it by hand'). Watch out: the 'placeholder' navigate was the agent model's own output, not a prompt or fixture. Tests: mission r175_r177_step_check.test.ts, aux-node r177_view_text.test.ts, pane r177_placeholder_navigate.test.ts; r159 and r168 expectations now name Changi.
