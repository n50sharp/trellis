---
title: "k62o: runner passes unsure card gates as not fully checked"
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_06aa5c55
id: l-2c78369c
scope: repo
status: active
replaces: l-260210c7
src: agent
touches:
  - aux/packages/mission/src/runner/card_loop.ts
  - aux/packages/mission/src/card/accept.ts
---

Decided: In aux/packages/mission/src/runner/card_loop.ts:328-330, unmet() filters g.met === 'no' so a required gate marked met='unsure' ends in review instead of reworking and blocking as gate_unmet before reaching aux/packages/mission/src/card/accept.ts:75-127. When status is 'done' and a required gate is unsure, runCard (card_loop.ts:634-637) labels the owner-facing end line 'done, not fully checked' and passes why=true to gateWords so the gate id and reason appear. reworkText (card_loop.ts:382) emits 'Not met:' only because unsure gates no longer enter rework.

Ruled out: Requiring a typed/clicked action in the action record before allowing an unsure unseen-input gate to pass. In Ryzen v1.3.5 run 20261220T091202-cards (mode=driving unseen outside a text box), chat.txt shows only skills_list, pane_list, skill_view (not found), and read the page (ok x2), so requiring a mutating action would still block that run. Changing accept.ts was ruled out because k62n (f7aeb5a2) already makes accept.ts:75-127 accept met='unsure' with non-blank evidence as 'accepted but not fully checked' while rejecting met='no', agent-only claims, missing gates, blank evidence, and wrong-kind returns fields.

Watch out: (1) card_loop.ts:289-291 checkMatch() returns met='unsure' for any card text input missing outside a text box, so card_evidence.test.ts PLANTED WRONG PAGE (OTHER_ROUTE) ends in review as G2:unsure ('done, not fully checked') rather than blocking; (2) card_loop.ts:359-360 unbackedClaims (k62m receipt check) still forces rework and blocks gate_unmet even when a gate is unsure; (3) card_loop.ts:582 learnEnd sends confirmed=true for any done result including one with an unsure required gate (not changed here); (4) cache dirs 20261220T011409-cards and 20261220T091202-cards contain chat.txt, mission.json, and summary.txt only (no full page snapshot or card JSON), and their block.text matches card_loop.ts:290 verbatim with card_report=0.
