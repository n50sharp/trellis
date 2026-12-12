---
title: "Mission static page tests: one file per page, run by glob"
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_155783e3
cost: { minutes: 29, tokens: 204352 }
id: l-eed93e2b
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/operate.test.mjs
  - aux/packages/mission/static/live-feed.test.mjs
  - aux/packages/mission/package.json
---

Decided: the per-card static test files for one page are merged into the page's keep file (assist-panel, memory, operate, welcome, learn, minion-operate, audit-tab); every test() title is verbatim, each former file sits in its own { } block so its differing helpers do not clash, and helpers that were identical share the keep file's copy (merge was scripted with acorn, not by hand). packages/mission package.json scripts.test now also globs static/**/*.test.mjs (same as packages/canvas), so the one-line src/**/*.static.test.ts bridges are gone (77 pure bridges, also the ones under src/assist, src/learn, src/ops, src/trust, src/minionui, src/kanban...); d52/r83/r89 and src/web/static-page.test.ts hold real tests and stay. Ruled out: folding the 'this id/file is gone' tests into one tombstone test (the card asked for it, but it renames/removes titles and CHANGELOG greps the titles; the R113b, R198-B1 and minion-operate removed-control tests each check different files); unifying the divergent makeOperateDom rigs (stop-running, r113c, r180 are different DOM subsets, only the no-mission one was keep + second canvas and now uses makeOperateDom({ second: true })); unifying waitFor timeouts. Watch out: a static test file must NOT import another *.test.mjs any more (operate.test.mjs imported loading.test.mjs, live-feed.test.mjs imported restart.test.mjs: both ran twice under the glob, removed). Node's combined --experimental-test-coverage report merges V8 ranges across processes and is NOT a line union: learn.mjs 838-840, memory.mjs 142-144, welcome.mjs 1092 and op_call.ts looked lost after the merge but no old file ever executed them in isolation and op_call.ts differs run to run; prove coverage by running each file in its own process and intersecting the uncovered sets per product file (done: only loading.mjs differs, because loading.test.mjs now runs itself). The old suite ran 44 titles twice (two bridges importing one file, e.g. kanban/report.static.test.ts importing ./static.test.ts), so the pass count drops by 44 (3187 -> 3143) while the set of unique titles is identical. A new static test needs no bridge file.
