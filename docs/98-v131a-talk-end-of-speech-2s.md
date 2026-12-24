# Talk: your turn ends after 2 s of silence (v1.3.1, card t_c2e60fe6)

Cheng, 17 Dec: "the before i finish my statement, it started processing. Need a longer delay of 2 sec".

## Cause

Talk sends what you said when vad-web reports the end of speech, and vad-web reports it after `redemptionMs` of silence. That was 750 ms for English, 650 ms for Chinese and 700 ms for auto (`auxiliary/packages/mission/static/voice.mjs:17-19`), so a thinking pause of under a second ended the turn.

## Change

`redemptionMs` is 2000 for en, zh and auto. Nothing else in the product changed: same minimum speech, same pre-speech padding, same thresholds, echo guard, barge-in, ACK timer, 30 s cap, frame shape, server and protocol.

## Proof in a real browser, against Ryzen

`scripts/v131a_pause_gate.mjs` opens Ryzen's Agent Chat page in headless Chrome, serves this branch's voice files into it and plays two sentences with a silence between them through a fake microphone. Chat messages are intercepted and not sent. Both runs on 17 Dec, same WAVs.

| | Before (700 ms, auto) | After (2000 ms) |
|---|---|---|
| **1.5 s pause**: utt frames | **2** (cut in two) | **1** |
| pause on the page clock | 1693 ms | 1567 ms |
| silence vad-web processed | 1344 ms | 1280 ms |
| status line during the pause | Hearing you, then **Thinking**, then Listening | **Hearing you** |
| utt sent after the last voiced frame | 700 ms and 694 ms | 2453 ms |
| transcript | "The mission is running on two machines." / "Do you want me to start the next card now?" | "The mission is running on two machines Do you want me to start the next card now?" |
| gate result | FAIL | PASS |
| **2.4 s pause**: utt frames | 2 | 2 |
| pause on the page clock | 2974 ms | 3275 ms |
| silence vad-web processed | 2240 ms | 2112 ms |
| utt sent after the last voiced frame | 656 ms and 660 ms | 3081 ms and 2225 ms |
| gate result | PASS | PASS |

The long case uses 2.4 s, not 2.0 s, because the fake mic's playhead drifts against the page clock (K63 measured about 100-200 ms). It also drops audio now and then: in one run on the fixed code the 2.4 s case sent 1 utt, with about 1 s of audio missing from it. The gate therefore counts the silence vad-web itself processed, and says `NOT MEASURED` (exit 2: run it again) when a case's pause arrived on the wrong side of 2 s. A trial run after that change got one such `NOT MEASURED` (1.5 s case, delivered as 1952 ms with the bound then at 1900 ms; the bound is now 1980 ms). The table is one full run of each with the final script.

Run it again:

```
node scripts/v131a_pause_gate.mjs <operate.html url> <sentence1.wav> <sentence2.wav> <out dir>
```

(These runs used `s1.wav` and `s3.wav` from the harness repo's `docs/v1.3.0/k60/`.) It is a by-hand gate: it needs a live voice server, Chrome and ffmpeg, and it is not wired into the merge or release scripts.

## Unit tests

In `auxiliary/packages/mission/static/voice.test.mjs`, run on Ryzen (mission package).

- Before the fix (9a8705cf): 4184 pass, 3 fail, 6 skipped. Failing:
  - `vadOptionsForLang: end of speech is 2 s of silence for every language` (750 !== 2000)
  - `voice: the 2 s end-of-speech window reaches vad-web for lang en` (750 !== 2000)
  - `voice: the 2 s end-of-speech window reaches vad-web for lang zh` (650 !== 2000)
- After the fix (d9206656): 4187 pass, 0 fail.

The tests for the status during the wait, the echo-guard values, and the ACK timer / announcement check passed before and after: they are guards. `createVoice` already had injectable `now`/`setTimeout`, so no new seam was built.

## What you will notice

- You can stop for about 1.5 s mid-sentence and keep going.
- When you have really finished, Talk waits about 2 s before it starts working (2.2-3.1 s after the last voiced frame in the runs above).

## Not changed, worth a look

An utterance is cut at 30 s of audio with no warning (`voice.mjs:6` and `:84`). More speech now stays in one utterance, so a long turn with short pauses can reach that cap and lose its end. The cap was out of scope for this card.
