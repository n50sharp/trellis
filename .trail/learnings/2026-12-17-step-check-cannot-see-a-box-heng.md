---
title: "Step check cannot see a box's value; add-on approvals refused for ttl 120"
author: Heng
date: 2026-12-17
branch: sf/trellis-harness/t_3c7e0446
cost: { minutes: 29, tokens: 157400 }
id: l-a857a2c5
scope: repo
status: active
src: agent
touches:
  - docs/v1.3.2/sc0/20261217T221118-steps/chat.txt
  - docs/v1.3.2/sc0/20261217T221118-steps/chat_full.txt
  - docs/v1.3.2/sc0/20261217T221118-steps/summary.txt
  - docs/v1.3.2/sc0/20261218T022357-steps/chat.txt
  - docs/v1.3.2/sc0/20261218T022357-steps/chat_full.txt
  - docs/v1.3.2/sc0/20261218T022357-steps/summary.txt
  - docs/v1.3.2/sc0/20261218T023232-steps/chat.txt
  - docs/v1.3.2/sc0/20261218T023232-steps/chat_full.txt
  - docs/v1.3.2/sc0/20261218T023232-steps/summary.txt
  - docs/v1.3.2/sc0/20261218T023748-steps/chat.txt
---

Decided (sc0, diagnosis, no product change): (a) the steps-path step check (runner/step_loop.ts check() L504-573 -> port.look -> learn/service.ts look L757-773) writes each element as role "name" and never the box value; aux-node learn_tool_access.ts extPaneRefs L141-163 drops the add-on's (value "...") flag and learn/types.ts PaneRef has no value field; positions.ts panelLines L63 skips [eN] lines. Ryzen ledger seq 73467 shows textbox "Choose a start" (value "Marina Bay Sands") 1.8 s before the check blocked step 2 (journal page had no 'Sands' line). (b) every add-on type-with-submit ask fails at once: panes.ts:1210 extOwnerApprove has no waitMs, so tools/src/owner_ask.ts sends ttl_s 120 (OWNER_ASK_WAIT_MS) and core broker/service.go:222 accepts only 0 or 900 for app.act -> 'could not ask the owner (broker: app.act ttl_s is fixed at 15m0s)'; no approval event in the ledger, so it is not an expired ask. Pane controller act.ts sends 900 and is fine. Terminal (agent-runtime loop.ts:418) and desktop (panes.ts:681) use the same askOwnerToRun default: same refusal by code reading, not run live. (c) mission_finding got {content:'x',text:'x'}; schema tools/src/mission.ts L68-73 has no content; no prompt teaches it; 0/4 repro. Ruled out: owner asleep / ask expiry for (b). Watch out: step_loop.ts:782 adds refused typing to run.typedNow and step_check.ts:303 then drops any box holding that text as an echo, so fixing the value read alone is not enough; card_loop.ts checkPage L95-105 has the same look + evidencePage weakness. The /mission/api/minion-panes/frame route gives 404 for add-on tabs. Mission mode is dropped at web create (f16), so the 'Operator' run ran Apprentice. NOT done: the step check fix (1/3 new runs, not proposed), Operator separation.
