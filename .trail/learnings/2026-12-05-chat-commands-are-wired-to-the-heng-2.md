---
title: Chat commands are wired to the live agent on both pages
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_c3d46177
cost: { minutes: 3, tokens: 17655 }
id: l-bed6959e
scope: repo
status: active
replaces: l-e0d8a281
src: agent
---

Decided: one engine (mission/src/assist/commands.ts) and one adapter set, no duplicates: assistControlFromTurns (assist/control.ts) gives createAssist its control and createMinionChatCommand (minionui/command.ts) gives createMinionChat its command. aux-node only plugs them in: wire_turns.ts agentControlOf(turns) turns AuxTurns (chat.cancel / chat.steer {queued} / new chat.btw -> runtime turn.btw, handler in api.ts) into AgentControlTurns; wire_services.ts passes assistControl (agent overlord-assist) -> missions.ts ctx.assistControl -> wire_ui_overlord.ts deps.control -> createAssist; wire_ui_minion.ts createMinionChat.command = createMinionChatCommand({... turns: agentControlOf(deps.turns())}). Runtime /btw (loop.ts btwTurn) is a one-shot call on a copy of agent.state.messages cut before any unanswered tool call, no tools, only a usage event lane btw is ledgered. Commands are their own request (POST /mission/api/assist/command) and the panels intercept them before the 'sending' guard. /stop bumps stopEpoch in createAssist so an ask in flight ends at its next step ('Stopped.'). Ruled out: my first inline command code in createMinionChat and assistChatControl in wire_turns.ts: both duplicated adapters an earlier commit (169c225e) already had; I deleted them. Ruled out: commands as text through POST /assist (queues behind the turn). Watch out: ls .trail/learnings | head -1 picked the wrong file for --replaces once; name the file exactly. Wire tests: wire_ui_overlord_r123, wire_ui_minion_r123, wire_ui_turns_r123 (aux-node).
