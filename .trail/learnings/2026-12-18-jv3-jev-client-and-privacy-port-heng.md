---
title: jv3 JEV client and privacy port deleted
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_a3414268
cost: { minutes: 5, tokens: 63924 }
id: l-0dbfbdbe
scope: repo
status: active
src: agent
touches:
  - aux/packages/memory/src/skill_runs.test.ts
  - aux/packages/mission/src/voice/notices.test.ts
  - THIRD_PARTY_NOTICES.md
  - schema/v1/events.json
  - docs/fast-decisions.md
---

Decided: deleted agent-runtime fast.ts (createFastDecider), fast_privacy.ts (hermes-jev privacy.py port: gateStrings/isSensitive/redact/normalize/luhn) with their tests, the index.ts re-exports, and the hermes-jev section of THIRD_PARTY_NOTICES.md; notices.test.ts now asserts the section, 'fast_privacy.ts' and 'Steve Darlow' are absent. Ruled out keeping the port under a plain name: trail callers gateStrings and git grep -w showed only fast.ts (chooseInner/front/yesnoInner) and its own test called it; the other luhn/redact copies (aux-sdk/src/redact.ts, browser-ext/netcapture.ts, pane netcapture.ts) are separate code, so no MIT notice is owed. Watch out: SkillRunVia in aux-sdk/src/types.ts keeps the value 'fast_route' (marked legacy) and memory/skill_runs.ts RAN_BY keeps 'a quick route', because old ledgers hold runs with via fast_route, schema/v1/events.json:4502 still lists it (jv4 does not touch it), and mission health_guard.test.ts/skill_run.test.ts still use it; removing it would show raw 'fast_route' to the owner. Pin test: skill_runs.test.ts 'jv3 an old skill_run record...'. NOT done here (jv4): core events.go fast_decision kind, schema, docs/fast-decisions.md, the no-JEV gate script.
