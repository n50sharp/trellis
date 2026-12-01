---
title: R89 overlord Talk to picker combines Agent and Machine
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_f65b90ba
id: l-36ac3d81
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/api.ts
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/mission/src/chat/api.ts
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/assist-panel.test.mjs
---

Decided: In assist-panel.mjs drawTalk(), replaced the two .at-agent and .at-machine selects with one native .at-select labelled 'Talk to' where every option formats as '<agent name> (<machine name>)'. Added additive fields (overlordInfo() / overlord on GET /assist/talk in assist/assist.ts and assist/api.ts; agent_name and machine_name on TalkTarget and ChatAgent in chat/api.ts) without renaming existing fields. Ruled out: reusing TalkTarget.name ('<machine> agent') as the agent profile name, or calling friendly('') when overlord machine name is unknown (friendly('') returns 'Machine (unnamed)'). Watch out for: keeping the R59 sig guard on talkRow so unchanged polls do not rebuild the select, and keeping the minion page's single 'Chat agent ✓' pill unchanged when !missionId && !hasMachines && mission.length === 0.
