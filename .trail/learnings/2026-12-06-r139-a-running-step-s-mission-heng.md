---
title: "R139: a running step's mission wins the attached tab over an older page pick"
author: Heng
date: 2026-12-06
branch: v1011-canvas
id: l-855f3661
scope: repo
status: active
src: agent
touches:
  - "aux/packages/aux-node/src/wire_services.ts#bindBrowserTabMission"
---

Decided: bindBrowserTabMission desired() now puts runner.currentMission() before the Operation page's pick (explicit), and stepStarted always stamps the step's mission (it no longer returns sync() when explicit is set). selection.get() answers explicit when the owner picked (else current), so GET /mission/api/selected, Agent Chat's selectedMission (wire_ui_overlord.ts handleAssist) and the canvas slot onPaneCanvas writes follow what the owner views, not the step holding the tab. After the step ends (run.running false), the next 3 s sync takes the tab back to the page pick. Why: R136 stepStarted deferred to the page pick, so on a minion whose page showed an older mission the tab stayed with that mission for the whole step and its agent met pane_list hiding it / E_FORBIDDEN (scope by missionOfAgent). The overlord already let its own steps win during agent turns (missions.ts createStepTabs hold), but not before the first turn (plan once-steps run after onStepStart). Ruled out: a step-end hook in run.ts to restore the pick at once (the 3 s sync already does it; one more runner option for a cosmetic delay). Watch out: with No mission picked a running step also takes the tab; Agent Chat with no mission still reports no mission via selection.get(). Reuse: none (Hermes Agent and pi have no browser tab-to-mission scoping).
