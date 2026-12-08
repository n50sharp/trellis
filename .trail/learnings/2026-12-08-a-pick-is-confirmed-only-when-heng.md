---
title: A pick is confirmed only when the picked row was really shown
author: Heng
date: 2026-12-08
branch: sf/trellis-harness/t_7ee087cd
cost: { minutes: 24, tokens: 161058 }
id: l-0156ec1b
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/plan/r184_pick_confirm.test.ts
  - aux/packages/mission/src/plan/command_step.ts
  - aux/packages/mission/src/runner/step_check.ts
  - aux/packages/aux-node/src/wire_learn_commands.test.ts
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/mission/src/runner/steps_commands.test.ts
  - aux/packages/mission/src/runner/r173_stale_step.test.ts
---

Decided (R184, retro review t_b5a40ce0): command_step.ts createCommandWay.direct confirms a pick step (picksOne: its words say select/pick/choose/identify/spot AND the answer gave a row) only when showAnswer returns shown:true: the app's show command ran for the picked row (inputs from the remembered row) and worked, or the answer's own view link names the picked row (viewNamesRow: callsign/id as a whole value in the address, e.g. sel=76d101). The answer's AREA view (data.view.url camera) is never proof: for a pick it is only opened as a fallback after the show command could not be used, and the line says 'opened the answer's area view only, X itself not shown'. 'ran in the background, nothing shown' and 'could not show it' both return picked without confirmed, so run.ts goes its normal not-confirmed path (agent, extra try, owner question); run.ts needed no change. A step with a row but no pick words (List orders, Find an aircraft... 'one is chosen') is still confirmed by the answer itself: aux-node wire_learn_commands.test.ts and steps_commands.test.ts rely on that. step_check.ts pickShown: a callsign counts in a title/heading row, or in a plain text row whose nearest heading above (only panel text rows in between, no control) is not an AI-chat/results/nearby/list heading (underDetailsHeading, NOT_DETAILS_HEAD_RE). Watch out: learn/service.ts look -> positions.ts panelLines puts rows naming the agent's words FIRST, before headings, so in practice a non-heading row naming the pick has a control above it and is refused; only a card heading (## SIA934) confirms. Ruled out: deciding 'pick' by seen.row alone (breaks plain list steps) or by the pick input alone (the R179 ownerPickWay sends no pick input).
