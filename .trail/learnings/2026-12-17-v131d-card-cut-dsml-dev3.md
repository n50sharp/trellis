---
title: "v131d card cut: DSML tool-call text, the action never runs, the reply claims done (history first)"
author: dev3
date: 2026-12-17
branch: main
id: l-131d0000
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/model_call.ts
  - aux/packages/agent-runtime/src/reply_clean.ts
  - aux/packages/agent-runtime/src/default_rules.ts
  - aux/packages/agent-runtime/src/session_store.ts
  - aux/packages/agent-runtime/src/loop.ts
---

Card t_640c4875 (key v131d, lane t3-claude, tier complex, v1.3.1 release gate, priority 11). Cut by dev3 from Cheng's 17 Dec line: "he keep not doing the action and claim it done. What has changed!".

Decided (verified from the saved session docs/e2e-effibit01/2026-12-17/session5-events-17dec.json, 374 messages, model deepseek/deepseek-v4-flash-0731): 8 assistant messages contain DSML markup; 7 have no toolCall block (indices 323, 340, 355, 361, 364, 369, 373), one (335) has DSML text plus a real pane_act call. First at 09:37:07Z, index 323: 618 chars of text ending in a full tool call written as text with U+FF5C FULLWIDTH VERTICAL LINE around DSML/parameter/invoke/tool_calls. A text-only message ends the turn, so the type/zoom never ran; index 330 then says "Done — Singapore is in view ... verified via the app readouts" with no tool call, and the agent later admits "I claimed the Singapore search before confirming". History before 323: 323 messages, 52 owner + 271 assistant, 885,477 chars. git grep DSML at 1496c218: no match; reply_clean.ts does not match this markup shape.

Decided (owner evidence): Cheng's 17 Dec "yes the /new bring back the agent right behaviour" makes the long session history the leading candidate; owner approval "Run it on effibit01 since the problem is here" allows the live reproduction on effibit01 for this card only, read-only on his chat minion-page-5-mxqv8gi8, inner pane 127.0.0.1:3000, separate session_id only, herdr pane + topic 27249 start/end, no node change/restart/install.

Card shape: diagnose first with numbers (replay contexts for index 323 = first DSML, and 340 = DSML now in history; arms full vs fresh vs DSML-stripped vs fixed; the real model on Ryzen and the real minion Chat client on Ryzen/effibit01), name the layer (history / provider-parser / 1.3.x change), then if and only if history is confirmed fix it in agent-runtime (force one compaction after dropping the bad reply, or a bounded window that keeps tool_call/tool_result pairs), plus the two cause-free guards: (1) DSML text with no toolCall is a failed call, dropped from session/history, retried exactly once, never shown as done; (2) a done claim for an action needs a successful page read after the action, else one corrective read or an honest line. Tests first, red before green after.

Watch out: the reply is stored and message_end is emitted in session_store.ts onAgentEvent before the turn can retry (message_end around :416-442), so guard 1 must act in model_call.ts modelStream before the message is stored/emitted; streamed deltas may already have reached the page, so guard 2 must make the final message_end/ledger/outcome carry the honest version. The saved DSML bytes use U+FF5C (no ASCII pipe); a detector on ASCII `|` alone misses them. Do not edit @trellis/context or add a provider/model change.

Ruled out: treating the 374-message file as editable, re-litigating "why 09:37Z" without the replay, and any fix that only strips stored DSML text from history (it cannot explain index 323, which had no DSML in its own history).

Card source: kanban_create tool (board trellis-harness), body file v131d_body.md in the cut task's workspace. Registered in ~/trellis-demo/.deploy/1.2.0/cards.txt as 't_640c4875 v131d' and merge131.list as 't_640c4875:v131d'; subscribed to telegram <telegram group> thread 27249 notify+wake (notify-list verified). Nothing was run on effibit01 by this cut.
