---
title: "R159: the step check is one capped read, and the agent's word counts unless the page shows failure"
author: Heng
date: 2026-12-07
branch: v1013-r159
id: l-82ab284b
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/runner/step_check.ts
  - "aux/packages/mission/src/runner/run.ts#MissionRunner"
---

Decided: run.ts #tryStep check() does ONE port.look (+ port.confirm) raced against CHECK_CAP_MS (4 s, step_check.ts withinCap); a read that throws or runs out of time is 'not read' and never a refusal. After the agent's turn, step_check.ts lenientVerdict accepts a step the agent ended with 'Step done: yes' when the page shows it in the asked state (on/active/enabled; FALLBACK/backup only with an aircraft count; the map near the place's coordinates from placesOf(specs), else any position readout) and refuses only on clear page evidence (explicit OFF, error text, map at another place). Why: Changi runs 1 and 3 (7 Dec) refused 'Live Flights: FALLBACK + 76 aircraft' for the word ON and '1.35N 103.99E' for the airport's name, each refusal costing an extra full agent turn (~1 min) and an owner question. Ruled out: a before/after page diff (would need a second read) and an agent turn to verify. Watch out: lenient never applies to chatOnlyStep (R146: the chat answer must carry the data), to SENSITIVE_STEP_RE steps, or when StepPort.confirm said no (that smarter check is final: tests that need a refusal on a FALLBACK page pass confirm). Row roles button/link are never state (a 'Turn X off' button means X is on). A lenient step is sent to the journal as outcome 'doubt' and sets run.doubted so a bare Stop ends the task. Tests: r159_fast_lenient_check.test.ts.
