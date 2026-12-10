---
title: "Talk to is Overlord, open missions and other machines; mission lines are named by machine and run"
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_c80566f5
cost: { minutes: 24, tokens: 335142 }
id: l-00a4b50c
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/mission/src/assist/api.ts
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/mission/src/assist/mission_lines.ts
  - aux/packages/mission/src/chat/api.ts
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/aux-node/src/r193_talk_to.test.ts
  - aux/packages/mission/src/assist/mission_lines_r193.test.ts
  - aux/packages/mission/src/ui/assist_panel_r193.static.test.ts
---

Decided (v1.1.1 D18, R193): GET /mission/api/assist/talk answers a new 'talk' list of TalkEntry {kind overlord|mission|machine, name, mission_id?, to?, online?, state?} (mission/src/assist/assist.ts talkList). It has Overlord, one entry per mission that isOpenMission (state not done, not archived; deleted ones are not listed; missions.ts openMissions over missions.list({})), and one per machine that is not this node's own (deps.isOwnMachine = wire_ui_overlord isSelf, so Ryzen's n-local is the Overlord entry, not 'another machine'). Names never hold ids: a mission whose plain name is its id becomes 'Unnamed mission', and a raw n_ key becomes 'Machine (unnamed)'. MissionChat.agents filters by the new option currentRun (missions.ts ofCurrentRun), so 15 old runs give no task entries. missionLinesOf(feed, history, now, names) sets agentName '<machine> · run <n>' on agent lines: the machine comes from the sender (minion:<node> through planMachines, overlord/own node through os.hostname) and the run from refs.task_id through taskRun/runNow. A line about no task takes the run of the nearest earlier task line, else the next one, else the current run. The panel (assist-panel.mjs drawTalkList) draws 'talk' when present. A mission entry calls openChat(id) (the same path as handle.setMission), and Overlord calls openChat(''), so the page's screen-operate POST goes with no mission_id and D14 treats it as the Overlord chat. Ruled out: deleting targets/offline/overlord and the old picker. Pinned tests we do not own (assist-panel.test.mjs Task agents, r89.test.ts, agent_chat_route.test.ts) use them, and the minion page has no openMissions dep, so createAssist only returns talkList when deps.openMissions is wired and the panel falls back to the old picker when 'talk' is missing (that is the minion page until D20). Watch out: planMachines only knows names after a fleet.status call (rememberNames). After a restart missionLineNames primes one fleet.status at most every 30 s, and until it answers a minion line reads 'Machine (unnamed) · run n'. chatName/plainName/OVERLORD in the panel are hoisted on purpose: fromLine can run before the const helpers further down are initialised. D20 must answer the same TalkEntry shape on the minion.
