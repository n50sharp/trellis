---
title: "R180 part B review fixes: explore bound to its agent, a read opens no tab, a mission holds its tab to the end, one session per chat"
author: Heng
date: 2026-12-08
branch: sf/trellis-harness/t_4275cac2
cost: { minutes: 1, tokens: 742 }
id: l-c2e692c3
scope: repo
status: active
replaces: l-0f11bc75
src: agent
---

Decided (supersedes the R180 part B learning; review t_8ddbf15c fixed on t_4275cac2): every pane/tab of a node is held by ONE session (TabHolds, mission/src/browserext/holds.ts): mission | chat | explore. (1) The main machine's exploring run is bound to the agent that runs its turns: wire_ui_overlord.ts overlordExploreChat passes agent OVERLORD_EXPLORE_AGENT ("overlord", the profile its runTurn uses) to createExploreChat, as the minion's explore chat passes its agent; without it holds.bindAgent never ran and every pane act of the explore was refused (chat:overlord vs explore:<sid>) and opened a second tab. (2) scope.ts gate has three modes: act (claims a free pane; another session's pane -> E_FORBIDDEN + own tab via openOwn), read = pane_snapshot (refused naming the session's own tab if it has one, but opens NO tab and claims nothing), look = kind screenshot (neither refused nor a claim). (3) A mission holds its pane until the mission ends (endMission: done/failed/stopped/archived via onMissionEnded) or the owner stops it here (MissionRunner.#halt / opening.stop -> #stopHolds -> #stopped set); NOT per turn and NOT on task.result/blocked: missionLive is true from its first task here (byTask/#sessions/#panes) until then, so HOLD_STALE_MS never frees a live mission's tab and its next task finds its pane still held. (4) A chat session is chat:<agent>#<chat session id> (chatSessionKey): pane_act sends ctx.sessionId -> agent-runtime pane-host.ts puts it in request.session_id (the Go core decodes pane.act/pane.snapshot params with DisallowUnknownFields, so only the free-form request can carry it) -> aux-node panes.ts strips it and passes opts.sessionId -> scope.ts. pane.snapshot and pane.list carry no session id: they count any chat of that agent as its own (isAgentsChat), harmless because a read claims nothing. Ruled out: a top-level session_id on pane.act (core rejects unknown fields, core not in scope); binding the explore run per (agent, chat session) (the agent's ctx.sessionId was not proven equal to the explore session id on the overlord path; a bound agent's every act is the explore run while it runs). Watch out: a mission whose mission.ended never reaches the machine keeps its tab until the owner's page pick or Take over (both always work); an act with no session id (older tool paths, fast_route) by an agent whose other chat holds the tab is allowed and leaves the hold as it is.
