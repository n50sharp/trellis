---
title: "N21: shared util/coerce.ts and util/text.ts"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_cf15b465
id: l-485e774f
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/browserext/scope.ts
  - aux/packages/mission/src/chat/task_context.ts
  - aux/packages/mission/src/fast/router.ts
  - aux/packages/mission/src/learn/blocker.ts
  - aux/packages/mission/src/learn/goal.ts
  - aux/packages/mission/src/learn/near_copy.ts
  - aux/packages/mission/src/learn/objective_nav.ts
  - aux/packages/mission/src/learn/plan_journal.ts
  - aux/packages/mission/src/learn/replay.ts
  - aux/packages/mission/src/learn/service.ts
---

Decided: created aux/packages/mission/src/util/coerce.ts (optStr, strOr, optNum, strList, asRecord) and aux/packages/mission/src/util/text.ts (clip, normSpace, words, originOf) with unit tests in util.test.ts because 47 mission files duplicated these helpers. Replaced exact-meaning copies in browserext/scope.ts (originOf), chat/task_context.ts (optStr), fast/router.ts (normSpace), ops/machines.ts (optNum), terminal/toolfeed.ts (strOr), traces/spans.ts (optNum), traces/metrics.ts (optNum), runner/steps.ts (optStr), learn/blocker.ts (normSpace), learn/goal.ts (normSpace), learn/near_copy.ts (normSpace), learn/replay.ts (normSpace), learn/objective_nav.ts (normSpace), learn/service.ts (normSpace), learn/plan_journal.ts (optStr). Ruled out: replacing copies with different semantics (e.g. non-trimming str, max-length slicing str, fallback-to-url originOf, custom-stopword words, whitespace-collapsing clip, non-negative num) because changing semantics would break callers.
