---
title: "Step check cannot see a box's value; every owner ask from aux refused for ttl 120 (with R5)"
author: Heng
date: 2026-12-17
branch: sf/trellis-harness/t_3c7e0446
cost: { minutes: 1, tokens: 1402 }
id: l-f52a2e71
scope: repo
status: active
replaces: l-a857a2c5
src: agent
---

Decided (sc0, diagnosis, no product change; supersedes the earlier note after a 5th live run R5, m-01MA2NMGG2GXP1682H6MDYH476). (a) The steps-path step check (runner/step_loop.ts check() L504-573 -> port.look -> learn/service.ts look L757-773) writes each element as role "name" and never the box value. aux-node learn_tool_access.ts extPaneRefs L141-163 drops the add-on's (value "...") flag (browser-ext snapshot.ts:304-305 writes it), and learn/types.ts PaneRef has no value field. positions.ts panelLines L63 skips [eN] lines. Ryzen ledger seq 73467 shows textbox "Choose a start" (value "Marina Bay Sands") 1.8 s before the check blocked step 2. The false block came in R0, R1 and R5: every run where the box really got filled (3 of 3), but 2 of the 5 runs on 18 Dec. End-to-end proof is for R0 only; R1 and R5 show the same block line without a value. Card A1 is now proposed with that count for the reviewer to weigh. (b) Every owner ask that aux raises through tools/src/owner_ask.ts askOwnerToRun fails at once. It sends ttl_s 120 (OWNER_ASK_WAIT_MS) and core broker/service.go:222 accepts only 0 or 900 for app.act. Live: add-on type+submit 8 of 8 in 4 runs; the terminal exec.run ask (agent-runtime loop.ts:414-418) VERIFIED refused in R5. The desktop ask (panes.ts:681) is code reading only. No approval event in the ledger or the assist list, so it is not an expired ask. The pane controller act.ts sends 900 and is fine. owner_ask.test.ts:120 passes because its fake broker does not run the ttl rule. browserext/service.ts sensitiveAsk L1459-1475 has no mode check. (c) mission_finding got {content:'x',text:'x'}; the schema (tools/src/mission.ts L68-73) has no content field and no prompt teaches it; 0 of 5 repro. Ruled out: owner asleep / ask expiry for (b). Watch out: step_loop.ts:782 adds refused typing to run.typedNow, and step_check.ts:303 then drops any box holding that text as an echo, so fixing the value read alone is not enough. card_loop.ts checkPage L95-105 has the same weakness. In R5 the agent got past the refused type by single key presses (not a sensitive act); this was seen once and is noted for the safety reviewers. Mission mode is dropped at web create (f16, merged on main, not installed on Ryzen 1.3.1), so both 'Operator' runs ran as Apprentice. NOT done: any fix (diagnosis card); separating the Operator effect (needs f16 installed); a ledger read for R1 and R5.
