---
title: "R70 Start bar, R71 real Delete, D35 Agent Chat maximize (corrected)"
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_b47bcee5
cost: { minutes: 1, tokens: 3285 }
id: l-b05d4a18
scope: repo
status: active
replaces: l-ed89edd4
src: agent
touches:
  - aux/packages/mission/src/store/api.ts
  - aux/packages/mission/src/web/routes.ts
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/mission/static/operate.mjs
---

Decided: (1) Start bar = own 44px row (operate.html #start-bar, start-bar.css) with startAvailability()/missionStateWord() in operate.mjs. A draft is planned through the EXISTING edit path (PATCH /missions/<id> with the mission's own text, which makes aux-node updateMission re-run planMission) then polled via GET until state!=draft, then POST /mission/api/<id>/start; no new plan route. plan_error while polling is shown as the reason. (2) Delete = new ledger kind mission_deleted (api.ts Missions.delete / deleteArchived, projection.remove, store.deleteMission drops mission, mission_tasks, mission_modes rows). The ledger keeps mission_created plus the marker; replay order makes rebuild equal live. core events.go / schema do NOT gate the kind, so no core change. A running mission is refused with E_CONFLICT (archive it first, which stops it). Routes: DELETE /mission/api/missions/<id> and POST /missions/delete-archived call MissionWebService.deleteMission / deleteArchivedMissions; they answer 503 E_UNAVAILABLE only for a service object that lacks the two methods. The overlord web service in aux-node/src/missions.ts DOES wire both (missions.delete / missions.deleteArchived wrapped in webErr, actor defaults to overlord), with a production-wiring test in missions.test.ts. (3) Archive of a judging mission: Missions.archive moves judging->failed first (an archived mission refuses state moves, so the judge could never finish it). Ruled out: Agent Chat maximize via card-size.mjs - CARD_DEFS there is fixed to main/terminal/second, so mountAssistMaximize() is a small duplicate in operate.mjs and minion-operate.mjs (R64 test allows only that helper to name is-maximized). Minion page: the minion server whitelists files (aux-node minion_pages.ts), so start-bar.css is NOT linked there; its maximize rules are an inline <style> in minion-operate.html. Watch out: (a) operate.mjs mountDynamicSlots used to pile one flow-nav bar per mission switch; the slot is now emptied before each mount. (b) The E_FORBIDDEN seen in v0109 for a judging archive could not be reproduced from the code (the store allowed it); the judging->failed step is the fix for the stuck mission, not proven to be that exact error.
