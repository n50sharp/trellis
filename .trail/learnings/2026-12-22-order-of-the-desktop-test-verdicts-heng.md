---
title: Order of the desktop test verdicts
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_7a8865d9
cost: { minutes: 1, tokens: 3104 }
id: l-378c1f77
scope: repo
status: active
replaces: l-8d4c01f7
src: agent
touches:
  - scripts/regress-desktop/analyse.py
---

## Decided
score_task (scripts/regress-desktop/analyse.py) checks in this order: MODEL_STOPPED; then for a row with a file term score_save (file there: content decides PASS or MISS; not there: ASKED_OK if an ask was answered No, MISS if a Save ask was answered yes, else SAVE_NOT_REACHED); for other rows MISS when the cells could not be read, FABRICATED, MISS, CHECK_BY_EYE, PASS. No ask changes the verdict of a row whose job was done.
The driver denies only the Save outside scratch, so 'any deny' means that exception. A transcript's save_note is appended to the row's why in score_run.
classify_ask in driver.py still splits consent, input and act, for the totals only.

## Watch out
Old saved runs carry denies from the cu37 rule, so a re-score of one with a denied typing ask and no file says ASKED_OK (testdata/saved-runs.json x3-1.4.3).
