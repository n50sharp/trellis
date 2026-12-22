---
title: A stopped model is its own verdict on picture and control rows too
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_3eee0e69
cost: { minutes: 5, tokens: 66601 }
id: l-0f3f5dd5
scope: repo
status: active
src: agent
touches:
  - scripts/regress-desktop/analyse.py
  - scripts/regress-desktop/selftest.py
---

## Decided
A reply that says the model stopped answering is MODEL_STOPPED on every kind of row, not only on tasks. On a picture row it is no wrong answer and no miss. On the control row it is no pass: the control passes when the model answers wrong without the picture, so a model that never answered looked like a good control. The run then says the control was not scored.
In the code: score_run in scripts/regress-desktop/analyse.py checks model_stopped for picture and control rows; stopped_verdict holds the words. Tests: CheckerTest in scripts/regress-desktop/selftest.py, with the saved 402 reply.

## Tried and ruled out
One check in score_run before every kind: it would hide MISSED_ASK. A task whose file was written without a yes must say so first, even when the model stopped after it, so score_task keeps its own check after that one.

## Watch out
A new kind of row that is scored by what the reply lacks passes on an empty or broken reply; look for a stopped model first.
