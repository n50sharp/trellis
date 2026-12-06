---
title: "Code facts become the same skills exploring saves, tested before save"
author: Heng
date: 2026-12-06
branch: sf/trellis-harness/t_f57551fb
cost: { minutes: 23, tokens: 317663 }
id: l-a1215d07
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/source/make.ts
  - aux/packages/mission/src/learn/source/extract.ts
  - aux/packages/mission/src/learn/source/facts.ts
  - aux/packages/mission/src/learn/source/make.test.ts
  - aux/packages/mission/src/learn/source/redact_source.test.ts
  - aux/packages/mission/src/learn/source/schema_fit.test.ts
  - aux/packages/mission/src/learn/source/schema_fit.ts
  - aux/packages/mission/src/learn/source/threats.test.ts
  - aux/packages/mission/src/learn/source/threats.ts
---

## Decided
- learn/source/make.ts is two steps: draftSourceSkills tests and writes nothing, saveSourceSkills saves what the owner kept (SRC-3's review card sits between). Only the fact -> skill mapping is new: tool_way.tryTool, replay.replaySkill, LearnOpsService, skillfile and share_pack.skillUid do the rest.
- The live command list is seed.collectSeed's SeedList and a command is named with objective.seedObjectiveName, so exploring and source give one objective and merge (also matched by the single tool, or the same direct keys). A failed test never replaces a saved skill; an unchanged command writes nothing (argument NAMES are compared, values differ run to run).
- A change command is never called. 'read' needs the source to say so (ToolFact.declaredRead), a read-only mark on the live list, or a read verb; the extractor's default 'read' is not trusted.
- redactSourceText (facts.ts) redacts only known key formats, card numbers, or digit+mixed-case strings not made of words. redact.secretText alone replaced names containing sk/pk/gho ('skipWhitespaceTokens', 'skyline_forecast_tool').
- pi-schema is imported by path from packages/tools/node_modules in schema_fit.ts: @trellis/mission does not depend on it and package.json was off limits.
## Tried and ruled out
- Bare import '@earendil-works/pi-schema' from mission: does not resolve (pnpm). createRequire: its exports have only 'import'.
- Address skills only when a file reads location.hash: dropped query keys read by client files.
- A second MCP client, schema validator or input filler: not written.
- Reuse: Hermes tools/threat_patterns.py -> source/threats.ts; tools/mcp_tool_schema.py + schema_sanitizer.py -> source/schema_fit.ts; tools/skills_sync.py _update_existing_skill (change only on real difference, keep old) -> make.ts. pi: pi-schema CoercingValidator. Hermes has no code-to-skill mapping.
## Watch out
- An address test only proves the address keeps the value, not that the app used it. Keys read only in files that declare routes are left out for that reason.
- A change command whose required input has no example is skipped (D108h shape), not saved.
- SRC-3 must pass knownRoutes (paths already in the app driver), or each rerun proposes the same read ops again.
- A skill saved without inputs whose direct value appears in its name is renamed by the loader on first read.
