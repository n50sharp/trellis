---
title: "R104b: owner-visible server text says Kheira, inside names kept"
author: Heng
date: 2026-12-02
branch: sf/trellis-harness/t_4dc9165a
cost: { minutes: 3, tokens: 87947 }
id: l-c26eed87
scope: repo
status: active
src: agent
---

Decided: only text a person reads changed Trellis -> Kheira. mission: openapp/auto.ts notSetUpNote/noAnswerNote (add-on fallback notes), openapp/minion.ts DESKTOP_CLOSE_MESSAGE, browserext/service.ts OPEN_TAB_NOT_CONNECTED/OPEN_TAB_TOO_OLD, assist/context.ts MACHINES_BLOCK_HEAD, chat/task_context.ts TASK_CONTEXT_HEAD, learn/uia_learn.ts ELEVATED_REASON, plan/turn.ts not-ready line, assist/assist.ts default reply name. aux-node: agent_profiles.ts ASSIST/PLANNER/WORKER personas, wire_turns.ts not-ready messages, tailnet.ts 'Open Kheira link' hint. agent-runtime: default_rules.ts DEFAULT_AGENT_NAME (the reply prefix 'Kheira: ' and the default rules), loop.ts fallback system prompt. tools: restart.ts description/approval/denied text. pane: desktop/types.ts ELEVATED_REASON, launch.ts, electron.ts, driver/op_call.ts challenge text, helper/uia-helper.ps1 UiaErr messages. cli, skills, fleet: nothing owner-visible said Trellis (the cli prints the trellis binary name, which is an inside name). Left on purpose (inside names): @trellis/* packages, Trellis-Login and Trellis-Live-Req headers, TRELLIS_* env vars, ProgramData\Trellis folders and TrellisAux/TrellisBoot tasks, the trellis binary in CLI usage/error lines, trellis_browser/trellisOnly event and option names, trellis.* trace attributes, code comments. Ruled out: a blanket sed (would rename paths and headers). Watch out: an owner whose rules.md or welcome.json was written earlier keeps the old name; only the default changed. Tests: kheira_names.test.ts in mission/src/openapp, aux-node/src, agent-runtime/src assert the Kheira text and that inside names stay; existing tests asserting visible text were updated, tests asserting inside names untouched. Pages and add-on are card R104a.
