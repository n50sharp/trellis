---
title: "k62n: an unsure card gate is accepted as not fully checked at the overlord; the runner side is held"
author: Heng
date: 2026-12-19
branch: sf/trellis-harness/t_7ec2909d
cost: { minutes: 1, tokens: 2049 }
id: l-260210c7
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/card/accept.ts
---

## Decided
accept.ts gateCheck (was gateMiss): a required gate the runner marked met=unsure WITH evidence is no miss any more. acceptCard returns to=accept, failed=[], unchecked=[gate], and a line that says 'accepted but not fully checked' plus 'G1 (says): evidence' (missWords) and 'say Stop to end the mission'. The mark rides the task_result text only; the result fields a later card reads (from_cards) stay the plain fields. A proven met=no, a gate the agent only claims (by!=runner), a missing gate, an unsure/yes with blank evidence and a wrong-kind answer field are misses exactly as before. AcceptDecision got a required unchecked field (empty for return/ask/block/failed).
This also closes a real path: the owner's Accept at the minion (card_loop.ts gateQuestion, finish with judged.gates) puts unsure gates in the report, and accept.ts then refused them again.

## Tried and ruled out / NOT done
card_loop.ts is NOT changed. unmet() (card_loop.ts, gates met!=yes) still sends an unsure required gate to the rework turn, then to the owner ask (Operator/Advisor) or task.blocked gate_unmet (Supervisor), so the card never reaches accept.ts in that case. Changing it flips tests in card_evidence.test.ts (L228 OSIRIS Operator ask, L288 k62j clock-only report, L422 k62m 191149 replay: 'Could not check', 'G2 ?'), a file this card does not own; the card's owns list only named card_loop.test.ts L199 and L269. The red test for it is in card_loop.test.ts as a todo test 'k62n (d)'. To finish: change unmet() to met===no only (keep the unsure gates in the report and in finish's gateWords), then drop todo and rewrite the two old tests plus the three card_evidence ones.
The two real Ryzen runs the card names (20261219T191149-cards, 20261219T175748-cards) do NOT show an unsure gate refused by accept.ts: both were stopped on the minion by card_loop (task.blocked gate_unmet, 'Card 1 not done') with met=no gates (G2 'not on the page as you quoted it', and a wrong-kind boolean field), never reaching the overlord.

## Watch out
k62m (t_9db30eaf, head 619c9273) was not on main when this card ran; this branch merged it (card_loop.ts, k62m receipt check unbackedClaims is untouched here and its tests card_evidence.test.ts L468-L502 stay green). Agent-claimed actions are checked on the minion only; accept.ts never sees the action record.
In the code: aux/packages/mission/src/card/accept.ts gateCheck, acceptCard, AcceptDecision.unchecked; accept.test.ts 'k62n (a)/(b)/(c)' and the CardLane test.
