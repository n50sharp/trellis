---
title: "R113m: a mission is pinned to the owner's machines; the owner can stop a running mission"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_4e0b7f7e
cost: { minutes: 14, tokens: 245063 }
id: l-febfd484
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/aux-node/src/missions_pinned_stop.test.ts
  - aux/packages/mission/src/chat/api.ts
  - aux/packages/mission/src/plan/parse.ts
  - aux/packages/mission/src/plan/plan_pinned.test.ts
  - aux/packages/mission/src/plan/turn.ts
  - aux/packages/mission/src/store/api.ts
  - aux/packages/mission/src/store/projection.ts
  - aux/packages/mission/src/store/store.ts
  - aux/packages/mission/src/ui/operate-stop-running.static.test.ts
---

Decided: the machines the owner picks live on the mission as Mission.machines (store/store.ts column machines, projection create/update, api.ts FIELD_KEYS + cleanMachines; names or node ids, any letter case). plan/turn.ts pinnedMinions/applyPinnedMachines runs in applyNamedMachine BEFORE the text-name rule, so a pin beats a name in the objective: a step on a picked machine stays, any other step moves to the first picked machine that can do it, one none can do keeps its machine and raises a plan gap. planningPrompt tells the planner (pinLines); planMission fails at once with 'pinned_offline: <names>' (plain line via plainPlanFailure, no planning turn spent) when NO picked machine is online; some online means plan on those. Stop: aux-node/src/missions.ts stopRunningMission (used by web.stopMission for a running mission, and by MissionChat via the new stopMission option for chat 'stop mission', regex STOP_MISSION_RE in chat/api.ts) cancels every unfinished task on every machine (taskCanceller.cancelAll, shared with archive) and moves running -> failed with reason 'stopped by <login>: ...'. It sends NO close_app: the existing end push (D48, unwireTrust.missionEnded -> paneAppHost.closeMission) closes only windows the mission opened and never an attached tab. The end report (R112f) already existed; its 'stopped' state only matched reasons with the words stop/archiv/cancel, so applyEvent now also takes /^stopped by /. operate.mjs startAvailability gives a running mission canStop:true (Stop shows, Start hides). Ruled out: closing panes explicitly on stop (that is what archive did and it closed the owner's attached tab); a new event kind for the pin (the ledger only checks the kind, not payload fields). Watch out: archive of a running mission still sends close_app per board pane, so it now skips pane ids shaped x-<n>-... (the add-on's tab ids, same test as openapp/minion.ts); the mission's own x- windows still close through the end push. core/internal/events/events.go payloadFieldsByKind and schema/v1/events.json do not list machines yet (outside this card's owns; nothing validates payload fields at append). mission-setup.html has no machines list yet: mission-setup.mjs reads #machines-list/.machine-input when present and otherwise keeps and re-sends the mission's machines, so saving never drops a pin. Assist (mission/src/assist) is not owned here: its chat does not know 'stop mission'; MissionChat.post does.
