---
title: A stopped model is its own verdict on every row
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_7a8865d9
cost: { minutes: 1, tokens: 3104 }
id: l-3776f7bf
scope: repo
status: active
replaces: l-0f3f5dd5
src: agent
touches:
  - scripts/regress-desktop/analyse.py
  - scripts/regress-desktop/selftest.py
---

## Decided
A reply that says the model stopped answering is MODEL_STOPPED on every kind of row. On a picture row it is no wrong answer and no miss. On the control row it is no pass: a model that never answered looked like a good control, so the run says the control was not scored.
In the code: score_run in scripts/regress-desktop/analyse.py checks model_stopped for picture and control rows, score_task checks it first for task rows; stopped_verdict holds the words. Tests: CheckerTest in scripts/regress-desktop/selftest.py with the saved 402 reply. model_stopped is also what run.sh uses to end the run (analyse.py --model-stopped).
