---
title: "use source code: the real overlord and minion write source_* ledger events"
author: Heng
date: 2026-12-06
branch: sf/trellis-harness/t_85dd6d46
cost: { minutes: 9, tokens: 5582 }
id: l-60cde659
scope: repo
status: active
replaces: l-aea8c332
src: agent
touches:
  - bench/source-score/results/2026-12-06-559642e148.json
---

Decided: wire_ui_overlord.ts passes audit to createNodeSourceChat as deps.append([{kind,payload}]); wire_ui_minion.ts keeps one module-level minionSourceChat and reads its audit sink from minionSourceAudit, set in wireUiMinion to deps.port.ledgerAppend (sensitivity internal), so the minion's page chat and the overlord's remote turn both log. Everything else of the earlier learning stands: make.ts saves every declared command with its own test result and lists left-out ones with why; wire_source_chat.ts swallows sink errors; bench scanBeforeReset searches planted secrets before every wipe. Watch out: say (progress lines into Agent Chat) is still not passed by the callers; progress reaches the owner in front of the answer only. Ruled out: building a second createNodeSourceChat per wireUiMinion call (two flows would race on one review store).
