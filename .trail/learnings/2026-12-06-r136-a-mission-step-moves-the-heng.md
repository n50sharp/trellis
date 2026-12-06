---
title: "R136: a mission step moves the attached tab to its mission before its first turn"
author: Heng
date: 2026-12-06
branch: main
id: l-c5e98dc3
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/runner/run.ts#onStepStart"
  - "aux/packages/aux-node/src/wire_services.ts#bindBrowserTabMission"
  - "aux/packages/aux-node/src/missions.ts#onStepStart"
---

Decided: MissionRunnerOptions.onStepStart (run.ts #runMission, after run.running=true, before the cleanup/steps/agent turn) is awaited with {id,name}; missions.ts passes MissionsContext.onStepStart through; wire_services.ts binds it late to bindBrowserTabMission(...).stepStarted, which stamps the owner's attached tabs with that mission at once (no page pick) or runs sync() (a page pick exists; the overlord's own steps already hold it via missions.ts createStepTabs). Why: a minion had only the 3 s sync, so a new mission's first turn right after another ended met the tab hidden from pane_list and E_FORBIDDEN on pane.act (scope.ts gate). Ruled out: stamping in paneAppHost.open (a step with no app-open, chat work, still needs the tab, and open runs in the hook before run.agent is known). Watch out: bindBrowserTabMission now returns the unbind function with a stepStarted property; a failing hook is logged and never stops the step. Reuse: none (Hermes Agent and pi have no browser tab-to-mission scoping).
