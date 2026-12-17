# cz0: a task-level mission card and its done check (v1.3.2, design, OWNER DECIDES)

Author: ChiefEngineer (t_1ca15fc9). Reviewer: Reach. No product code changed. Item 19.

## 1. Question

Cheng, 17 Dec (verbatim): "Do a detail analysis first. Dont just fix. Is the card too much info and or little info. It
should be at task level and let the agent figure it out and not step by step instructions".

So: what should a mission card say to the agent, and who decides it is done? Short answer of this design: the card says
the task (outcome, app, inputs, owner rules, what to report). The code keeps the bookkeeping. "Done" is decided by what
the agent reports plus a check that its numbers and its quoted lines are really on the page, not by page words the
planner guessed in advance.

This design does NOT promise a speed gain. The measurement below shows none.

## Evidence

Every line says VERIFIED (I read the code or the file today, or the run log says so) or GUESS.

### What the card is today (code, read 18 Dec on main cff538f4)

1. VERIFIED. The card type has 18 fields (`card/types.ts:57-76`): ids, card x of y, title, objective, apps, constraints,
   limits, information {inputs, from_cards, skills_hint, learned, owner_notes}, gates, returns, watch, mode,
   plan_approved, after.
2. VERIFIED. `validateCard` rejects a card without 1 to 4 gates (`card/validate.ts:226-230`), rejects a `page` gate
   without `expect` words (`validate.ts:253-255`), and fills limits 600/150/30 when absent (`validate.ts:120-134`,
   `types.ts:24-28`). A card that is only a task sentence is rejected today.
3. VERIFIED. The planner is told to fill all of it, and the answer shape it copies shows a `page` gate with
   `"expect":["<words the page shows when done>"]` (`plan/cards_prompt.ts:30-38`, field rules `:52-65`). The code fills
   card_id, mission_id, card_no, cards, mode, plan_approved, from_cards itself (`cards_prompt.ts:174-188`).
4. VERIFIED. What the agent reads (`card/render.ts:57-111`): mission id and "card 1 of 1" (`:60`), mode and
   plan_approved (`:61`), after (`:63`), objective, the app line WITH the tab rule (`:22`), constraints, "Limits: wall
   600s, idle 150s, soft_requests 30" (`:77`), inputs, skills hint (`:90`), learned (`:91`), owner notes, every gate with
   its expected page words (`:95-96`, `:37`), returns, and a 6-field report rule (`:103-108`).
5. VERIFIED. The same rules reach the agent two or three times in one first turn. `firstText` (`runner/card_loop.ts:57-66`)
   joins the rendered card + `appRuleLines` + the fixed runner rules. The tab rule is in `render.ts:22` AND
   `runner/turn_text.ts:209`. "Do not reload the page" is a planner constraint AND `NO_RELOAD_RULE` in the fixed rules
   (`turn_text.ts:218`). The mode is `render.ts:61` AND a planner constraint ("Mode: Operator: ..."), seen in the full card
   the compare sent (`~/.cache/card-compare-ryzen/20261218T005825/full-r1.jsonl`, first `send` line).
6. VERIFIED. Size of the design's own example card: 1,948 chars / 286 words for "route Marina Bay Sands to Sentosa"
   (analysis `~/.hermes/scripts/trellis/mission-card-analysis-17dec.md` point 1; the compare's full cards were 1,912-2,018
   chars).

### Who decides "done" today (code)

7. VERIFIED. The page-word gate is in the RUNNER, not in `card/accept.ts`: `checkPage` (`runner/card_loop.ts:95-105`) looks
   for each planner-written `expect` phrase on the page, as written. `card/accept.ts:82-111` only reads the runner's
   verdicts (`gateMiss`, `accept.ts:65-71`: a gate counts only when `by: "runner"`, met yes, with evidence) and the
   returns types (`returnMisses`, `accept.ts:49-63`). The card body named `card/accept.ts`; the code says `card_loop.ts`,
   so this design follows the code.
8. VERIFIED. An evidence check that needs no guessed words already exists: `page_matches_answer` → `checkMatch`
   (`card_loop.ts:151-167`) looks for each REPORTED value on a fresh page read, skipping textbox/searchbox/combobox lines
   (what was typed is not the app's answer, `:153-154`). Today it is optional (G3 in the example card, "optional").
9. VERIFIED. Two weak spots in `checkMatch`: a number matches ANY equal number anywhere on the page (`valueShown`,
   `card_loop.ts:146-149`, e.g. "22" matches a clock or a flight count), and nothing ties the values to the inputs, so a
   page still showing the PREVIOUS route passes the previous route's numbers.
10. VERIFIED. The agent's own gate claims are kept only as `claimed`; the runner decides `met` (`card/report.ts:44-52`).
    Unknown report fields are ignored by the parser (`report.ts:95-160`), so a new report field does not break an old
    build.
11. VERIFIED. A card that fails `validateCard` is not an error: `cardFor` returns undefined (`card_loop.ts:44-49`) and the
    task silently runs as steps or one plain turn (`runner/run.ts:627-634`). This decides the rollback below.
12. VERIFIED. Learning uses the gate texts: `learnSpec` builds done_when from `gate.says` (`card_loop.ts:349-351`), and
    `checkPage` also accepts a learned "done shows" line matched by `gate.says` (`:101-102`).

### What the measurement says (Ryzen 1.3.1, Overlord chat, 18 Dec)

13. VERIFIED (run logs). Final table, 5 valid runs per way, 15 routes, after 4 reruns for an Edge link drop
    (`~/.cache/card-compare-ryzen/20261218T005825/summary.txt` + rerun `20261218T013029/summary.txt`; I added the valid
    rows myself and they match the orchestrator's note of 01:40):

    | way | chars | ok | avg s | avg steps |
    |---|---|---|---|---|
    | full card | 1,912-2,018 | 5/5 | 103 | 19.2 |
    | short task card | 415-443 | 5/5 | 112 | 17.6 |
    | one sentence | 88-99 | 5/5 | 96 | 20.0 |

    0 DSML text calls in 15. "ok" and the numbers are what the agent wrote, not checked against the page.
14. VERIFIED. Card size made no difference to success or speed on this simple route. The spread inside one way (e.g.
    short 69-206 s) is bigger than the gap between ways.
15. VERIFIED, and it matters for the done check. The compare's own "ok" is a word check (`card_compare_ryzen.py:37-38`:
    any "N min" and "N km" in the last reply). It marked 3 FAILED runs ok: sentence-r7, full-r10, short-r11 in
    `20261218T005825`. The agent honestly said "I couldn't do this one", then quoted the previous route's numbers
    ("the last thing I actually saw ... Bukit Timah Nature Reserve → VivoCity, 25 min / 14 km"). A check on words or on
    "fields present" passes a stale answer. The done check must look at the status and at the page, and tie the numbers
    to the inputs.
16. VERIFIED (limit of the evidence). The compare pasted the card as chat text to the Overlord. It did NOT go through
    `runCard`, so the gates, the rework turn and the review lane were not exercised. Item 16 (cards cannot be started
    from outside) still holds.
17. GUESS. That the agent inside the mission worker (not the Overlord chat) does as well with the short card. Item 13 is
    the Overlord chat only.
18. GUESS. That DeepSeek as planner writes a short card more reliably than the 13-field one. Not measured.
19. GUESS. Whether OSIRIS shows the start/destination names OUTSIDE a text box next to the result. The inputs tie in
    option B depends on it; the first step of cz1 is one page read on Ryzen to find out (see Cards).

## Options

### A. Keep today's card

- What: no change.
- Cost: 0.
- Risk: the planner keeps guessing page words; a correct agent is blocked when the page says it differently (the 17 Dec
  failure class, evidence 7); a stale number passes when the planner makes G3 optional (evidence 8-9). The agent keeps
  reading 3x duplicated rules and bookkeeping (evidence 4-5).
- Migration: none. Rollback: none.

### B. Short task card + evidence done check (RECOMMENDED)

The card the agent reads (target ~500 chars for the OSIRIS example; mine, by hand, 520 chars, an estimate until cz1's
render test counts it):

```
Task: Find the driving route from Marina Bay Sands to Sentosa in OSIRIS and report its travel time and distance.
App: OSIRIS (http://127.0.0.1:3000), in the owner's browser tab.
Inputs: start=Marina Bay Sands; destination=Sentosa; travel_mode=driving
Owner rules:
- <only the mission's own rules that the runner does not already say>
Report: end with one ```card-report block: {"status": "done"|"needs_info"|"blocked"|"failed", "summary",
"result": {"route_minutes": number, "distance_km": number, "via": text, may be left out},
"evidence": [the lines on the page that show the result, copied exactly], "reason" or "question" when not done}
```

What leaves the prompt (stays in the stored card and in code):
- mission id, card id, "card x of y", after, plan_approved (`render.ts:60-63`). The runner and the lane use them.
- the mode line (`render.ts:61`) and the planner's "Mode: ..." constraint: the runner enforces the mode (asks in
  `card_loop.ts:419-425`, `:450`, `:461`; the pane gate of sf1). The planner prompt says: no mode, tab, reload or time
  rules in constraints, the runner says those.
- the tab rule in the app line (`render.ts:22`): `appRuleLines` already says it (`turn_text.ts:209`).
- limits (`render.ts:77`): code (`card_loop.ts:379`, `:389`, `:458`), never the agent's business.
- skills_hint and learned (`render.ts:90-91`): how-to. Stored cards keep the fields (they load); render drops them; the
  planner prompt stops asking for them. The runner's own learned "done shows" (evidence 12) stays, it is code.
- gates and their expect words (`render.ts:95-96`) and the "gates" array in the report rule (`render.ts:106`).

What the done check becomes (runner, `checkGates`, `card_loop.ts:180-188`):
1. status: `done` needed for accept; `failed` stays an honest no (today's rule, `accept.ts:86-88`). A "couldn't do it"
   with numbers is NOT done (evidence 15).
2. report fields: every `returns` field present and of its kind (today's `checkAnswer`, `card_loop.ts:130-142`).
3. evidence lines: each line the agent quoted is on a fresh page read, outside text boxes (same filter as
   `card_loop.ts:154`), and every reported value appears INSIDE one of the quoted lines (fixes the loose number match of
   evidence 9).
4. inputs tie: every text input value (start, destination) appears in the quoted lines or elsewhere on the page outside
   text boxes. This is the stale-page guard (evidence 9, 15). GUESS whether OSIRIS shows them there (evidence 19); if
   it does not, cz1 keeps 1-3 and the owner decides (open point 3).
No planner-written page words anywhere. One page read for all of it, as today (`lookOnce`, `card_loop.ts:75-86`).

How it is stored, so old builds and old cards keep working (no schema change):
- `card_version` stays 1. The planner no longer writes gates; `parseCardsReply` (`cards_prompt.ts:174-190`) fills two
  gates in code: `G1 answer` over all returns, `G2 page_matches_answer` over all returns, both required. A stored new
  card therefore still passes today's `validateCard` (1-4 gates, `validate.ts:228`), so a rollback runs it through
  today's `checkMatch`, not silently as steps (evidence 11).
- New code reads the gates by kind, not by expect words: a `page` gate in an OLD stored card is still checked as today
  (keep `checkPage` for loading old cards only; the planner never writes one again).
- `evidence` is a new optional report field; the old parser ignores it (evidence 10).

What `validateCard` keeps: objective one sentence + {placeholders} in inputs (`validate.ts:42-60`), apps are the
mission's apps (`:62-118`), returns well formed (`:165-177`), gate fields name returns (`:216-222`), after only earlier
cards (`:275-291`), watch null, mode valid. It keeps accepting 1-4 gates and `page` gates (old cards). Change: none
needed for B; the "no expect, no card" rule only matters for old cards.

How `cards_prompt.ts` shrinks: the CARDS_SHAPE (`:30-38`) loses gates, skills_hint, learned; the field rules (`:52-65`)
lose the gates, skills_hint and learned lines and gain "constraints: only the owner's own rules; never mode, tab, reload
or time limits". Planner fills 9 fields instead of 13 (title, objective, assignee, after, apps+where, criterion_refs,
constraints, information {inputs, owner_notes}, returns).

- Cost: cz1, 5 pts (one complex build, owns listed in Cards).
- Risk: (a) agent writes no evidence lines → rework turn says so, then the owner is asked (today's path, `card_loop.ts:457-468`);
  (b) inputs tie false negative on an app that only shows inputs in boxes (open point 3); (c) the learning loses
  `gate.says` texts; cz1 builds done_when from the objective + returns instead (`card_loop.ts:349-351`).
- Migration: none for data. Stored v1 cards load and run as today (old gates checked as today).
- Rollback: revert cz1. New stored cards carry code-made G1/G2, so the old build checks them with `checkAnswer` +
  `checkMatch`. VERIFIED by reading `validate.ts:226-273` and `card_loop.ts:169-177`; cz1 adds a test that an old-build
  shaped validate accepts a new card.

### C. One sentence + report fields

- What: card = objective sentence + returns; no app line, inputs or owner rules shown.
- Cost: cz1 minus 1 pt. Speed: one sentence was 96 s vs 112 s short, inside the spread (evidence 14), so no real gain.
- Risk: loses the owner rules on the card (the mission's own rules, e.g. "do not book") and the app "where" for a
  multi-app card; the inputs hide in the sentence where the runner cannot tie them to the page (step 4 of B). The
  Overlord's merge of results needs named fields, which C keeps.
- Migration and rollback: same as B.

## Verdict

B. It does what Cheng asked: the card says the task, not the clicks, and the agent works it out. It removes the two
things that hurt a correct agent or let a wrong answer through: the planner-guessed page words (evidence 7) and the
loose, optional value check (evidence 8-9, 15). It keeps the card a valid v1 card so old cards and a rollback both work.

Why not A: keeps the guessed page words and 3x duplicated rules; no gain from keeping them (evidence 13-14).
Why not C: no speed gain to buy (evidence 14) and it drops the owner rules and the inputs the stale-page guard needs.

Not promised: speed, fewer steps, or better success on simple routes. The compare shows none (evidence 13-14).
Lead cause of the 17 Dec mission block is the steps-path step check (sc0), not the card; cz1 runs after sc0.

OWNER DECIDES before cz1 is created:
1. B, A or C.
2. Drop `learned` and `skills_hint` from what the agent reads (recommended yes; the short card in the compare had
   neither and went 5/5).
3. If OSIRIS does not show the inputs outside a text box: keep the inputs tie as "ask the owner" (safer, more questions),
   or drop it (fewer questions, a stale page can pass when the agent misreports).
4. Can cz1 change `runner/card_loop.ts` and `card/report.ts`? They are not in today's cz1 owns (see Cards).

## Cards

cz1 is held in `scripts/v132_cards.py:449-459` (wave 6, after cz0 and sc0, t3-claude, 5 pts, hold = owner's yes on cz0).
It matches this design except for these changes, which the orchestrator applies to the script before creating it:

1. owns: ADD `runner/card_loop.ts`, a new `runner/card_evidence.test.ts`, and `card/report.ts`. Reason: the page-word
   gate and the value check live in `card_loop.ts:95-167` (evidence 7-9), and the `evidence` report field is parsed in
   `report.ts`. Without them cz1 cannot build B. Current owns (render, validate, accept, types, card.test, accept.test,
   cards_prompt, cards_prompt.test, learnings) stay.
2. title: keep. steps, replace the second step with:
   "First, read the OSIRIS result page once on Ryzen (route set, the pane read the runner uses) and record whether the
   start/destination names show outside a text box; write it in the handoff (this decides the inputs tie, cz0 open point
   3). Then tests first (all red on main, quote the runs): render of the cz0 example card has no mission id, card x of
   y, limits, mode, skills hint, learned, gates, and is under 700 chars; a stored old card with a page gate still
   loads and is checked as today; the planner reply with no gates gets G1 answer + G2 page_matches_answer, both
   required, and passes today's validateCard; PLANTED WRONG PAGE: page shows 25 min / 14 km for another route, report
   says done 25 / 14 for the card's inputs → not accepted (inputs tie or evidence-line miss), rework says why; report
   value not inside any quoted line → not accepted; report status failed with numbers → honest no, not done.
   Then build: render, cards_prompt shape, parseCardsReply fills G1/G2, checkMatch checks quoted evidence lines and the
   inputs, learnSpec done_when from objective + returns."
3. test field: "render size and content per cz0; old card loads and checks as today; planted wrong page is not accepted;
   failed-with-numbers is not done".
4. after: keep [cz0, sc0]. accept: keep ACC("mission") (Ryzen only via ryzen-test.sh).
5. No new card. The live check of B inside the mission worker (evidence 16-17) needs item 16 (cards started from
   outside); it is a follow-up for when that lands, not part of cz1.
