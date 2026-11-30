---
title: "R70 Start bar, R71 real Delete, D35 Agent Chat maximize"
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_b47bcee5
cost: { minutes: 30, tokens: 267228 }
id: l-ed89edd4
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/store/api.ts
  - aux/packages/mission/src/web/routes.ts
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/mission/src/store/projection.ts
  - aux/packages/mission/src/store/store.ts
  - aux/packages/mission/static/operate.html
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/src/web/types.ts
  - aux/packages/mission/static/operate.css
  - aux/packages/mission/static/card-size.mjs
---

Decided: (1) Start bar = own 44px row (operate.html #start-bar, start-bar.css) with startAvailability()/missionStateWord() in operate.mjs. A draft is planned through the EXISTING edit path (PATCH /missions/<id> with the mission's own text, which makes aux-node updateMission re-run planMission) then polled via GET until state!=draft, then POST /mission/api/<id>/start; no new plan route. plan_error while polling is shown as the reason. (2) Delete = new ledger kind mission_deleted (api.ts Missions.delete / deleteArchived, projection.remove, store.deleteMission drops mission, mission_tasks, mission_modes rows). The ledger keeps mission_created plus the marker; replay order makes rebuild equal live. core events.go / schema do NOT gate the kind (mission_finding and mission_msg are appended the same way), so no core change. A running mission is refused (E_CONFLICT) - archive stops it first. Routes: DELETE /mission/api/missions/<id> and POST /missions/delete-archived call optional MissionWebService.deleteMission / deleteArchivedMissions (503 E_UNAVAILABLE without them). (3) Archive of a judging mission: Missions.archive now moves judging->failed first (an archived mission refuses state moves, so the judge could never finish it). Ruled out: Agent Chat maximize via card-size.mjs - CARD_DEFS there is fixed to main/terminal/second and the file is not in this card's owns, so mountAssistMaximize() is a small duplicate in operate.mjs and minion-operate.mjs (R64 test updated to allow only that helper to name is-maximized). Minion page: the minion server whitelists files (aux-node minion_pages.ts), so start-bar.css is NOT linked there; its maximize rules are an inline <style> in minion-operate.html. Watch out: (a) aux-node/src/missions.ts is NOT wired yet: add deleteMission: (id, actor) => missions.delete({mission_id: id, by: actor||'overlord'}) and deleteArchivedMissions: (actor) => missions.deleteArchived({by: actor||'overlord'}) to the web service object, with webErr wrapping, until then the Delete routes answer 503. Delete on a running mission should archive (stop) first there. (b) operate.mjs mountDynamicSlots used to pile one flow-nav bar per mission switch; the slot is now emptied before each mount. (c) The E_FORBIDDEN seen in v0109 for a judging archive could not be reproduced from the code (the store allowed it); the judging->failed step is the fix for the stuck mission, not proven to be that exact error.
