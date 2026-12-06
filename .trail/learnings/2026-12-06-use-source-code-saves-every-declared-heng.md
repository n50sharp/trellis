---
title: "Use source code saves every declared command, even one that failed"
author: Heng
date: 2026-12-06
branch: sf/trellis-harness/t_85dd6d46
cost: { minutes: 30, tokens: 15861 }
id: l-aea8c332
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_source_chat.ts
  - aux/packages/aux-node/src/wire_source_chat_audit.test.ts
  - aux/packages/mission/src/learn/source/make.test.ts
  - aux/packages/mission/src/learn/source/make.ts
  - bench/source-score/README.md
  - bench/source-score/cases.mjs
  - bench/source-score/host.mjs
  - bench/source-score/run.mjs
  - bench/source-score/source-lib.mjs
  - bench/source-score/test/cases-fake.test.mjs
---

## Decided
make.ts commandRows now keeps EVERY command row (keep=true): a failed read is saved marked not working, a needs-key command and one whose required input has no safe value (new outcome 'unchecked', test untested) are saved untested; only a command the running app does not list (and needs no key) stays in draft.skipped, and draftSourceSkills says them all in ONE chat line (leftOutLine). The review card (assist/source_chat.ts leftOutText) still shows only 8 + 'and N more' and refuses Keep on a failed op: that file is not owned by this card. A failed row never replaces an existing skill (mergeRows 'same').
wire_source_chat.ts createNodeSourceChat takes audit (ledger) and say (chat line), passes them to createSourceChat and createSourceReviews; sink errors are swallowed (telemetry, not a gate, as Hermes tools/skill_ledger.py); with no say the lines go in front of the answer.
Bench: scanBeforeReset in cases.mjs searches the planted secrets in skills folder, ledger, chat, cards, egress before EVERY reset (SC1 output was wiped unread before); bench host model_tokens is null so SOURCE_TOKENS says measured=false.
Ryzen run 6 Dec (results/2026-12-06-559642e148.json): SC1 covers 26 of 44 (was 16), working 16, 45 skills (was 26); SC1 still fails (mark 24 ok, working 20 not met: the new skills are untested/not working because the keyed services are not set up there).
## Tried and ruled out
Grouping skipped names in one review line: loses the count the audit uses. Hiding the 8 test-fixture names (loose, leaf, show...) the code reader finds in GEV test files: that is extract.ts scope, not done. Reuse search: Hermes skill_ledger.py (idea only), skills_guard format_scan_report (already used); pi has nothing for chat ledger events.
## Watch out
wire_ui_overlord.ts and wire_ui_minion.ts do not pass audit/say yet (not owned): a real node writes no source_* ledger events until they pass audit (deps.append / port.ledgerAppend) and say (assistRef.postAgent). 'Show in gods eye view' still matches no ability (answer key in bench/explore-score).
