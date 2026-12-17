# 101 v1.3.1 v131d: measured history size vs the model writing its tool call as DSML text

Card `t_8319fc6e` (numeric diagnosis for `t_640c4875`). Diagnosis only: no `src/*.ts` change, no push,
no deploy. Every number below was recomputed from the raw session export with
`python3 scripts/v131d/verify_numbers.py` (machine output in `scripts/v131d/verify_numbers.json`,
turn-position addendum in `scripts/v131d/verify_addendum.py`, DSML shape in `scripts/v131d/verify_shape.py`).

Data: `docs/e2e-effibit01/2026-12-17/session5-events-17dec.json`, 374 messages = 63 `user_msg` + 311
`assistant_msg`, first event 01:18:03Z, last 09:48:50Z on 17 Dec 2026.

## Verdict

- **"Long history is a hard threshold above which the model stops emitting toolCalls" — REFUTED.** 27 clean
  toolCalls, all of them *above* the first failure's history size, and the session's last clean call carries
  1,030,258 chars of history — 144,781 chars *more* than the first failure — 5.001 s before the next failure.
- **"Long history raises the probability of a DSML-only reply" — CONFIRMED in this one session.** 0 failures
  in 271 replies below 885,477 chars; 7 failures in 40 replies at or above it (Fisher exact two-sided
  **p = 3.6e-07**). The measurable transition is a *band*, not a point: last clean call before the first
  failure at **881,902 chars / 322 messages**, first failure at **885,477 chars / 323 messages** — 3,575 chars
  and one message apart.
- **The threshold is not isolated by this data.** History size and elapsed time are perfectly collinear in a
  single session, and the export has no `tool_result` events and no system prompt, so every character count
  here is a lower bound on the real request. Separating size from time needs the live arm (below), which was
  not run.

## Headline numbers

History size of a reply = `sum(len(json.dumps(msg)))` over `messages[0:index]` with `json.dumps` defaults
(`ensure_ascii=True`, `", "` / `": "` separators) — the scale on which the card's 885,477 figure was measured.
Token counts are `chars / 4` estimates, marked as such.

| point | index | UTC | history chars | messages before | est. tokens | reply |
|---|---|---|---|---|---|---|
| last clean toolCall before the first failure | 322 | 09:37:00.097 | **881,902** | 322 | ~220,476 | `pane_act` |
| **first failure** (DSML text, no toolCall) | 323 | 09:37:07.850 | **885,477** | 323 | ~221,369 | DSML-only |
| mixed reply (DSML text + real call) | 335 | 09:39:10 | 917,655 | 335 | ~229,414 | `pane_act` |
| last failure | 373 | 09:48:50.090 | 1,032,069 | 373 | ~258,017 | DSML-only |
| **last clean toolCall overall** | 372 | 09:48:45.104 | **1,030,258** | 372 | ~257,565 | `pane_act` |

- `history-size-at-last-success` (immediately before the fault): **881,902 chars / 322 messages**
  (853,236 chars on the compact UTF-8 scale).
- `history-size-at-first-failure`: **885,477 chars / 323 messages** (52 owner + 271 assistant messages; the
  parent card's context rebuild counted 300 tool calls with stand-in results, not included here).
- `history-size-at-last-success` (overall, after 6 further failures): **1,030,258 chars / 372 messages**.
- First failure at **85.9 %** of the largest history that still produced a clean toolCall; median failure
  history 1,006,253 chars (97.7 % of the maximum clean-call history), so failures do not simply track size.
- Failure text is short and constant in shape: 618, 472, 526, 635, 523, 350, 404 chars (median 523).

## Below / at-or-above the first-failure history (885,477 chars)

| band | replies | clean toolCalls | text-only | DSML+call | DSML-only | DSML-only rate |
|---|---|---|---|---|---|---|
| < 885,477 chars | 271 | 220 | 51 | 0 | **0** | **0.0 %** |
| ≥ 885,477 chars | 40 | 27 | 5 | 1 | **7** | **17.5 %** |

Fisher exact two-sided on that 2×2: **p = 3.57e-07**. No DSML of any kind — text channel or thinking
channel — appears anywhere below the threshold; the minimum history size of any offending reply is therefore
exactly the first one, 885,477 chars / 323 messages.

Per band (rate = DSML-only / replies):

| history band | replies | clean calls | text | DSML+call | DSML-only | rate |
|---|---|---|---|---|---|---|
| 0–100k | 30 | 23 | 7 | 0 | 0 | 0 % |
| 100–250k | 50 | 38 | 12 | 0 | 0 | 0 % |
| 250–500k | 85 | 69 | 16 | 0 | 0 | 0 % |
| 500–700k | 42 | 36 | 6 | 0 | 0 | 0 % |
| 700–800k | 31 | 27 | 4 | 0 | 0 | 0 % |
| 800–900k | 38 | 31 | 6 | 0 | 1 | 2.6 % |
| 900–950k | 14 | 9 | 3 | 1 | 1 | 7.1 % |
| 950–1,000k | 9 | 7 | 1 | 0 | 1 | 11.1 % |
| ≥ 1,000k | 12 | 7 | 1 | 0 | 4 | 33.3 % |

0 / 238 replies below 800,000 chars failed; the rate rises 2.6 % → 7.1 % → 11.1 % → 33.3 % across the bands
above it, while clean toolCalls continue in every band (27 of them above the first-failure size).

## Secondary patterns (all measured, none sufficient on its own)

1. **Reply position inside the turn.** All 7 DSML-only replies are continuation replies of their turn
   (positions 2, 2, 2, 3, 3, 3, 5, 7), i.e. they follow at least one tool round; 0 of the 11 first-of-turn
   replies above the threshold failed (9 of those 11 were clean toolCalls). Non-first replies: 0/219 below
   the threshold vs 7/29 above it (p = 1.5e-07); non-first vs first-of-turn *within* the ≥885,477 band is
   7/29 vs 0/11, p = 0.16 — suggestive, not significant at this sample size.
2. **Turn structure.** 7 of the 7 failures sit in turns that produced ≥2 assistant replies (7 of 54
   multi-reply turns = 13.0 %; 0 of the 9 single-reply turns; p = 0.58 — not a real signal on its own).
   Each affected turn produced exactly one DSML-only reply.
3. **Preceding tool.** `pane_act` 3, `pane_snapshot` 3, `skill_view` 1. No tool is singled out; the DSML text
   itself carries **no tool name** (see shape below), so no tool-specific claim is possible.
4. **Timing.** The 7 failures arrive 3.5–7.8 s after the previous assistant reply (median 4.9 s) against a
   median of 5.9 s before clean calls — no timing signal. Wall clock is a different matter: the first
   failure lands 8 h 19 m 04 s after session start and the whole failure run is 11 m 42 s wide, but elapsed
   time and history grow together in one session, so this is the same collinearity as the size effect.
5. **The 09:09–09:24Z regression window** (70 assistant replies, history 634,921 → 851,599 chars, ~212,900
   tokens estimated) contains **0** DSML replies of any kind — consistent with the ≥885,477 band and with the
   card's 0/82 regression requests.

## Shape of the offending text (all 8 replies)

Measured with `scripts/v131d/verify_shape.py` over every assistant message containing U+FF5C:

- `<` + U+FF5C + `tool_calls` + U+FF5C (opening envelope): **absent in 8/8** replies.
- `<` + U+FF5C + `invoke` + U+FF5C and `invoke name=`: **absent in 8/8** — the tool name is not recoverable.
- `</` + U+FF5C + `parameter` + U+FF5C: present in all replies; the text starts at a `parameter name="…"` line.
- `</` + U+FF5C + `invoke` + U+FF5C present 8/8; `</` + U+FF5C + `tool_calls` + U+FF5C present in the 7
  DSML-only replies, absent in 335; U+FF5C only, **0 ASCII pipe** in 8/8; DSML never in a `thinking` block
  (0/311).
- Index 335 keeps its real `pane_act` call (`chatcmpl-tool-8b1c47f7726ea1b1`) beside a leaked closing
  `</` + U+FF5C + `invoke` + U+FF5C.

Every DSML-only reply starts its markup at `parameter name="…"` and ends at the closing envelopes: the
opening `tool_calls` envelope and `invoke name="…"` are missing from the stored text, so the tool name is
gone with them.

## What this does not prove

- **One session, one build.** 311 assistant replies, 7 failures, all on 17 Dec 2026 09:37–09:48Z. The
  absence of failures below 885,477 chars is a *lower bound* on the fault's exposure, not a proof that no
  session under that size can fail. The 95 % upper bound on the rate below the threshold is ≈1.1 % (0/271).
- **The counts are lower bounds on the request.** The export has only `user_msg` / `assistant_msg` events: no
  `tool_result` events, no system prompt. Tool results are replaced by stand-ins in the rebuilt context, so
  the real request was larger than 885,477 chars at index 323; the true token count is unknown.
- **Size vs time is confounded.** Only a replay can separate "history size" from "how long the process has
  been up / how many provider round-trips have happened".
- **The stored text is post-parser.** The missing opening tags and tool name fit a streaming tool-call parser
  consuming the envelope upstream (provider side or the client's openai-completions parser) and letting the
  body through as content — index 323 had 0 prior DSML replies, so "the model copies stored DSML" cannot
  explain it. Which layer is responsible is *not* established by this data.

## Live arm: not run (blocker named)

The card allowed a live `/new` chat on effibit01. It was not run in this attempt:

- The model is reachable only through the core egress (`model_call.ts modelStream` → `fetch.ts makeCoreFetch`
  → the core pipe `\\.\pipe\trellis-core`, key held by the core). A read-only probe of that pipe from the ssh
  user returned `connect EPERM \\.\pipe\trellis-core` on **both** effibit01 and Ryzen — the pipe ACL admits
  only the node's own accounts, and changing that is a node change this card forbids (probe recorded in the
  parent card's attempt-2 write-up, harness-workspace `docs/101-v131d-dsml-tool-call-as-text.md`).
- The product arm instead (`POST /mission/api/assist` with a fresh session_id) would either need the saved
  history written into the node's stored state (forbidden: no live session tampering) or would drive the
  OSIRIS tab the owner has attached, unattended.
- No `scripts/v131d_measure.sh` exists in this repo (checked: `ls scripts/ | grep measure` → empty), so the
  orchestrator's live run left nothing here to quote.

Consequence: no fresh-chat arm and no size-sweep arm. `scripts/v131d_dsml_replay.mjs` is deliberately not
written — a replay script that cannot reach the model is not evidence.

## Numbers that must not be misread

- 885,477 chars ≈ 221,369 tokens (chars/4) is a **lower bound** on the request at the first failure, not a
  context-window measurement. Any history cap must sit below ~221k tokens with margin; this data only proves
  "0 failures observed at or below 881,902 chars ≈ 220,476 tokens".
- 27 clean toolCalls exist at or above 885,477 chars, up to 1,030,258 chars: history size is a **probability
  factor**, not a switch.
- The DSML-only replies carry no tool name and no opening envelope (8/8), so "which tool the model tried to
  call" is not recoverable from the export.

## Reproduce

```bash
cd /home/ngom/fleet-workspaces/trellis-harness/trellis
python3 scripts/v131d/verify_numbers.py    # headline + buckets + failures -> scripts/v131d/verify_numbers.json
python3 scripts/v131d/verify_addendum.py   # turn position, thinking channel, per-turn counts
python3 scripts/v131d/verify_shape.py      # opening/closing DSML tags per offending reply
```
