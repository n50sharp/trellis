---
title: MC1 S1 mission card contract and card-report parsing
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_0ed3c7ef
id: l-7e74a2eb
scope: repo
status: active
src: agent
---

Decided: keep mission/src/card/ (types.ts, validate.ts, render.ts, report.ts) self-contained and pure without wiring index.ts, planner, or runner yet (those belong to mc2-mc9). Reused Mode/MODES/MODE_RULES from mission/src/trust/modes.ts, appFor/originOf/AppRecord from mission/src/plan/parse.ts, and coerce helpers from mission/src/util/coerce.ts. CardGate.fields supports both Record<string, string> (answer gates) and string[] (page_matches_answer gates) as in design 2.2/2.3; omitted after defaults to [] and omitted limits default to {wall_s:600, idle_s:150, soft_requests:30} so the 2.3 worked example validates and round-trips. Watch out: per design 8.6 Change from 2.3, CardReport uses summary (Hermes kanban_complete/kanban_block field names) inside a fenced card-report block rather than a card_report tool, and parseCardReport moves any agent met value into claimed while forcing met='unsure' and by='agent' so only the runner decides gates. Not done here: runner execution/gate checking (mc2/mc4), planner cards prompt/fan-out (mc3/mc5), overlord dispatch/review (mc7), board/chat UI (mc6/mc8/mc9).
