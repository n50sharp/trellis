---
title: "Main-machine steps hold the owner's attached tabs while they run (D109d)"
author: Heng
date: 2026-12-06
branch: sf/trellis-harness/t_b2eb4641
cost: { minutes: 18, tokens: 210420 }
id: l-c0266715
scope: repo
status: active
src: agent
---

Cause (read from the code, reproduced in aux-node/src/missions_d109d.test.ts; the Ryzen chat export keeps no raw tool error): no lease holder was involved. mission/src/browserext/scope.ts scopePanesToMission shows a mission's agent only the add-on tabs stamped with its mission. On a minion wire_services bindBrowserTabMission stamps tabs with the running mission; on the main machine the Operation page's pick (web.selection, explicit, also 'none') wins, so a step of any other mission got an empty pane_list and 'this browser tab belongs to another mission' on snapshot and act, while the overlord page (unscoped list) still showed the tab. The agent reported that as 'held by another'. Decided: missions.ts createStepTabs defines the web.selection accessor (wire_services assigns the real one later), and localMissionRunner's runner.agents().runTurn holds the tabs for the step's mission; the owner's pick made meanwhile is kept and applied when the last step ends. Ruled out: missionOfAgent returning undefined on the main machine (the agent would meet every mission's tabs, unlike a minion); editing scope.ts or wire_services (not needed). Watch out: the hold ends with runTurn, not with the task; two steps at once give the tabs to the latest one, as on a minion; a page that never picked is left on the last step's mission. Add-on tabs (x-...) have no Take over at all: panes.ts sends live.lease only to PaneController.applyLease, which answers E_NOT_FOUND for them, so only Kheira's own panes can be held (message: pane/src/controller/lease.ts heldReason, used by pane.ts snapshot and act.ts).
