---
title: "v131d measured: DSML-as-text is a size-dependent probability, not a cut-off (0/271 below 885,477 chars, 7/40 above, p=3.6e-07)"
author: scout
date: 2026-12-17
branch: main
id: l-131d0001
scope: repo
status: active
src: agent
touches:
  - docs/101-v131d-dsml-tool-call-as-text.md
  - docs/e2e-effibit01/2026-12-17/session5-events-17dec.json
  - scripts/v131d/
---

Card `t_8319fc6e` (numeric diagnosis for `t_640c4875`, v1.3.1 v131d). No product change.

Decided (measured on the saved session, `len(json.dumps(msg))` scale — the card's 885,477 figure; recomputed
independently at attempt 2 with `scripts/v131d/verify_numbers.py` + `verify_addendum.py` + `verify_shape.py`,
machine output `scripts/v131d/verify_numbers.json`): the first DSML-only reply (index 323, 09:37:07.850Z) has
**885,477 chars / 323 messages / ~221k tokens** of history before it; the last clean toolCall before it (index
322) has **881,902 chars / 322 messages** — a 3,575-char, one-message gap. The **last** clean toolCall in the
session (index 372, 09:48:45.104Z) has **1,030,258 chars / 372 messages**, i.e. 144,781 chars *more* history than
the first failure, and it fires **5.001 s before** the last DSML-only reply (373). Below 885,477 chars: 271
replies, **0** DSML-only (0/220 clean calls, 51 text; rate ≤1.1% at 95%). At/above: 40 replies, 7 DSML-only,
1 DSML+call, **27 clean toolCalls**, 5 text — Fisher exact two-sided **p = 3.57e-07**.

Ruled out: "long history has a hard threshold, above which the model stops emitting toolCalls". It is a rising
probability — 0/238 below 800k chars, then 2.6% (800–900k), 7.1% (900–950k), 11.1% (950k–1,000k), 33.3% (≥1,000k) —
with clean calls interleaved at the same size and minute. Also ruled out: "stored DSML text teaches the next reply"
(clean calls occur with up to 6 prior DSML-only replies in history, and index 323 had 0 prior DSML).

Secondary pattern (new at attempt 2): every DSML-only reply is a continuation reply of its turn (positions
2,2,2,3,3,3,5,7); 0/11 first-of-turn replies above the threshold failed (9 of the 11 were clean calls), so
7/29 non-first vs 0/11 first-of-turn, p = 0.16 — suggestive, not significant. No timing signal in reply gaps
(3.5–7.8 s before failures, median 5.9 s before clean calls); preceding tool split pane_act 3 / pane_snapshot 3 /
skill_view 1; DSML never appears in a thinking block (0/311).

Watch out (numbers that must not be misread): the export has **no `tool_result` events and no system prompt**, so
885,477 chars is a lower bound on the real request; tokens are chars/4 estimates. Compaction arithmetic from the
orchestrator's reading (B ≈ 690k tokens) puts the first failure at **32% of B** and **53% of T1** — the existing
compaction could never have fired before the fault. Any cap must sit below ~221k tokens with margin; the data only
proves "0 failures observed at or below 881,902 chars ≈ 220,476 tokens". History size and elapsed time (8 h 19 m
to the first failure) are perfectly collinear in one session. The DSML-only replies carry **no tool name** and no
opening `tool_calls` / `invoke name` tag (8/8; the text starts at a `parameter name=` line), so no tool-specific
correlation can be claimed; U+FF5C only, **0 ASCII pipe**.

Live arm: not run. At attempt 2 the model is reachable only through the core pipe `\\.\pipe\trellis-core`, which
returns `connect EPERM` from the ssh user on both effibit01 and Ryzen (probe recorded in the parent card's
attempt-2 write-up), and the product arm would need the saved history written into node state or unattended
driving of the owner's attached tab — both forbidden by the card. No `scripts/v131d_measure.sh` exists in this
repo (`ls scripts/ | grep measure` → empty), so the orchestrator's run left nothing here to quote.
`scripts/v131d_dsml_replay.mjs` is deliberately not written: a replay that cannot reach the model is not evidence.
Detail: `docs/101-v131d-dsml-tool-call-as-text.md`.
