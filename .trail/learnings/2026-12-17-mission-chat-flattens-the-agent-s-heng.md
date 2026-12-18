---
title: "Mission chat flattens the agent's answer, so tables never reach the minion side"
author: Heng
date: 2026-12-17
branch: sf/trellis-harness/t_cb0ba0d4
cost: { minutes: 59, tokens: 244722 }
id: l-d5eb522d
scope: repo
status: active
src: agent
touches:
  - docs/v1.3.2/k62a-reply-compare.md
  - docs/v1.3.2/k62a/run-20261217T222040Z-round2/M-A1-r2.chat.json
  - docs/v1.3.2/k62a/run-20261217T222040Z-round2/M-A1-r2.jsonl
  - docs/v1.3.2/k62a/run-20261217T222040Z-round2/M-A1-r2.mission.json
  - docs/v1.3.2/k62a/run-20261217T222040Z-round2/M-A2-r2.chat.json
  - docs/v1.3.2/k62a/run-20261217T222040Z-round2/M-A2-r2.jsonl
  - docs/v1.3.2/k62a/run-20261217T222040Z-round2/M-A2-r2.mission.json
  - docs/v1.3.2/k62a/run-20261217T222040Z-round2/M-A3-r2.chat.json
  - docs/v1.3.2/k62a/run-20261217T222040Z-round2/M-A3-r2.jsonl
  - docs/v1.3.2/k62a/run-20261217T222040Z-round2/M-A3-r2.mission.json
---

Decided (k62a, card t_cb0ba0d4, Ryzen 1.3.1, 16 asks 17 Dec 21:03-22:46Z): the Overlord chat vs mission worker format gap is NOT the system prompt. Both agents get the same REPLY_STYLE (agent-runtime/src/default_rules.ts:68, reply_style.ts) and the same model. The mission runner posts the step answer through aux/packages/mission/src/runner/step_loop.ts:711 plainText(said, RESULT_MAX) (runner/progress.ts:28): all lines joined with a space and clipped at 400 chars, so a Markdown table, bullets or a numbered list cannot survive (seen live: M-A3-r2 '1. ... 2. ... 3.' on one line, cut mid-word). Prompt differences are real but secondary: main-machine steps run on agent 'overlord' (fleet.ts:274 selfAgent, persona 'overlord planner', Role tester, 16 toolsets) vs 'overlord-assist' (7 locked toolsets); the installed assist persona still starts 'You have no tools' because upgradeAssistPersona (aux-node/src/agent_profiles.ts:169) keeps an old persona head. assist.ts:586 still says 'Start your reply with your name only' against REPLY_STYLE. Ruled out: model choice (both deepseek-v4.1-flash), chat rendering (same chat-render.mjs). Watch out / NOT done: no mission reached a final answer (0 of 6 OSIRIS, plain question stays draft with plan_error 'step 1 uses http://127.0.0.1:3000 which is not in the mission's apps' 2 of 2), so the final-report format of a finished mission was not compared; why port.confirm refused load steps in round 1 (step_loop.ts:504 check) is not proven; mission model-call counts not measured. Typing refusals 'app.act ttl_s is fixed at 15m0s' are sc0 card B1, on both sides. Missions adopt the owner's open OSIRIS tabs (opened_by owner): never close tabs by mission label. Findings: docs/v1.3.2/k62a-reply-compare.md.
