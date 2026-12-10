---
title: "Facts with time: subject + kind on remember, a new value closes the old one, recall as_of"
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_d83205af
cost: { minutes: 1, tokens: 1919 }
id: l-7b61b70b
scope: repo
status: active
src: agent
---

Decided: a fact is a memory item remembered with subject + kind (memory/src/remember.ts). The open value of the same (agent, subject, kind) is closed in the same ledger append (op close, valid_to = the NEW value's valid_from, not now, so 'true on <date>' has no gap). A value whose valid_from is before the open one is history: it gets valid_to = the open one's valid_from and closes nothing. memory_facts (db.ts FACTS_SQL, PK item_id) is a derived table filled in projection.ts applyFact from the memory_write payload; close/forget also set its valid_to. recall as_of (recall.ts recallFilter, asOfInstant): a day means the end of that UTC day; include_closed is ignored with as_of; recency counts from as_of. aux-node memory.ts validates memory.recall as_of in recallPlanParams because ProviderRegistry.recall swallows provider errors (a bad as_of would silently return no hits). memory.manage history is SQL in aux-node (#factHistory) because memory/src/index.ts does not re-export recall.ts helpers; edit and restore carry the item's subject + kind (#factOf). agent-runtime recall_query.ts extractAsOf maps on / back on / as of <date>, 'what was ... in <month>', 'back in <month>' to as_of (a day without a year that falls after today means last year; never after today). Ruled out: evalset/cases-m8.json, because eval.ts loadEvalCases reads every evalset/cases-*.json and eval.test.ts pins exactly 50 cases, so the 6 M8 cases live in facts_time.test.ts like recall_query.test.ts M3_EXTRA; a second triple store (Mnemosyne triples.py is ported for its shape only). Watch out: episode questions ('what happened on', 'what did we decide on', 'what was <verb>ed on') get no as_of, or notes saved later about that day would be hidden. aux-node factKeyOf repeats projection.ts factKey (same regex): change both together.
