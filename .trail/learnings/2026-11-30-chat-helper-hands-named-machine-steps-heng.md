---
title: Chat helper hands named-machine steps to that agent and waits; answers return whole
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_0787a336
cost: { minutes: 17, tokens: 222862 }
id: l-27a85894
scope: repo
status: active
src: agent
---

Decided (D38/D39/R69, v0.10.15). The operate Chat helper (assist.ts answer()) now sees the selected mission's brief (missionBrief) - the 'snapshot is empty' came from deps.context never being wired in wire_ui_overlord, so the snapshot was undefined. A step or objective naming a machine ('ask effibit01 agent', '@effibit01') makes the helper emit take_work {machine,...}; handOff() resolves it with findMachine (D32 names), calls work.take({wait:true}) and WAITS on its done promise, posts the machine's full answer into the chat as '<machine>: ...' (the panel's fromLine matches the label prefix, not '<label> agent:'), then loops (MAX_HANDOFFS 8) with handoffPrompt. wire_ui_overlord subscribes task.result/task.blocked, reads the result blob with blob.get and resultTextOf (runner stores {summary}), resolves waiters, and relays non-waiting jobs (mission agent take_work, direct chat) into the chat. Truncation cause: the mission agent's tell_machine path used shortResult() = first line, 200 chars + '...'; now the full text is posted and fed back. ChatWork status was also cut to 300 chars; now whole. R69: PLAIN_REPLY (chat/plain_reply.ts) is in assistPrompt, missionAgentPrompt, workPreamble and runner turnTextFor; withPlainRule() prefixes machine-agent turns in wire_ui_minion chatTurn and the local main-machine turn (skips work: watch checks, which answer JSON). Ruled out: prefixing in assist.ts machineTurn calls - agent_chat_route.test.ts (not ours) asserts the exact prompt text and 'It answered: <result>'. Ruled out: making api.ts fall back to the selected mission for operate - GET history and POST would use different session ids. Watch out: a task run on the overlord's own node does not arrive through port.subscribe, so a hand-off to the main machine only ends by the 10-minute wait timeout (resultWaitMs); planner messages (plan/turn.ts) are not owned by this card and still lack the rule.
