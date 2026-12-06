---
title: Skills made from code are tested first and merge with explored ones
author: Heng
date: 2026-12-06
branch: sf/trellis-harness/t_f57551fb
cost: { minutes: 6, tokens: 19246 }
id: l-becfeadd
scope: repo
status: active
replaces: l-a1215d07
src: agent
touches:
  - aux/packages/mission/src/learn/source/make.ts
  - aux/packages/mission/src/learn/source/make.test.ts
---

## Decided
- make.ts is two steps (draftSourceSkills writes nothing, saveSourceSkills saves what the owner kept) so a review card fits between.
- Commands are named from seed.collectSeed + objective.seedObjectiveName, as exploring does, so both give one skill. A failed test never replaces a saved one; reruns compare argument names, not values.
- A change command is never called. The extractor's default 'read' is not trusted (ToolFact.declaredRead, live mark or a read verb needed).
- redactSourceText hides known key formats, card numbers and digit+mixed-case strings not made of words. redact.secretText alone ate names containing sk/pk/gho. Cost: a lowercase-and-digits key that is not hex and not in a key= assignment now passes.
- Reuse: Hermes threat_patterns.py -> source/threats.ts; mcp_tool_schema.py + schema_sanitizer.py -> source/schema_fit.ts; skills_sync.py _update_existing_skill (unchanged source writes nothing). Keeping the old version is our D97, not Hermes. pi-schema coerce for inputs.
## Tried and ruled out
- Bare or createRequire import of pi-schema from mission: neither resolves; imported by path from packages/tools/node_modules (no package.json change).
## Watch out
- An address test proves the address keeps the value, not that the app used it; keys read only in route files are left out.
- A change command with a required input and no example is skipped.
- The chat flow must pass knownRoutes, or each rerun proposes the same read ops.
