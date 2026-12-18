---
title: "Task-level mission card: done is checked from quoted page lines, not planner words"
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_7d8adc93
cost: { minutes: 1, tokens: 3077 }
id: l-da05df6b
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/card/render.ts
---

## Decided
- The agent reads only the task (aux/packages/mission/src/card/render.ts renderCard): Task (objective), App + where, Inputs, From earlier cards, Owner rules (constraints + owner_notes), Report rule with "evidence". No ids, card x of y, after, mode, limits, skills hint, learned or gates. The cz0 example renders at 625 chars (cz0 guessed 520).
- page_matches_answer (runner/card_loop.ts checkMatch ~L186) means: every line in report.evidence is on a fresh look outside textbox/searchbox/combobox lines (confirmedText ~L169; plainLine ~L161 drops [eN] refs, quotes, (checked)/[on]); every reported value must be INSIDE a confirmed quoted line (a number elsewhere, like the clock "ZULU 01:15:38Z", does not count); every text input of card.information.inputs must show on the page outside a box.
- An input the page does not show gives "unsure", never "no": owner decision 18 Dec (cz0 open point 3, "ask the owner"). Why: Ryzen's ledger (seq 79357, 18 Dec 01:09Z) shows OSIRIS keeps start/destination only as textbox values, and learn/service.ts look lists a textbox by its label only, so "Marina Bay Sands" is never in the runner's read. Effect: on OSIRIS a card gets one rework turn and then the owner's Retry/Accept/Stop question (Supervisor: blocked gate_unmet).
- parseCardsReply (plan/cards_prompt.ts) fills codeGates (G1 answer over all returns + G2 page_matches_answer, both required; a card with no returns gets G1 page_matches_answer alone) only when the planner wrote no gates. The prompt does not ask for gates, skills_hint or learned; skills_hint and learned are stored as [] (machineSkills deleted).
- status "failed" is an honest no: judge() returns it with result {}, gates [] and no page look; CardLane.accept (card/accept.ts) also records result {} for a failed report, so numbers the agent saw last never reach a later card's from_cards, also when an older minion sends them.
- learnSpec done_when = objective + "Reported: <returns fields>." (no gate texts). reworkText names checks by their says, never G-ids (the agent never sees ids).

## Tried and ruled out
- Replacing planner-written gates with codeGates too: the owner's plan message (plan/plan_words.ts) shows each gate's says as "Done when", and aux-node/src/r112c_plan_approval.test.ts holds the planner's own gate texts there. So a reply that still carries gates keeps them and is checked the old way.
- Tying the inputs to textbox values: it would catch the stale OSIRIS page (the boxes hold the previous route's names), but look does not read box values and the owner chose "ask the owner". A later card can offer it to the owner.

## Watch out
- Every string input is tied, e.g. travel_mode=driving: OSIRIS shows a "DRIVE" tab, never "driving", so such an input always ends in the owner question.
- A quoted line counts only if one look line CONTAINS it (or a look line of 40+ chars is its clipped start, since look cuts names at 80). An agent that joins two page lines into one quote fails; the rework says which quote was not found.
- checkPage is kept only for old stored cards with page gates; its learned "done shows" match by gate.says, which learnSpec no longer feeds.
- Not built by cz1: the live check of a card inside the mission worker (cz0 evidence 16-17); cz1 made no live mission run.
