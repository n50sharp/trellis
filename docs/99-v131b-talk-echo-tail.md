# v1.3.1 Talk: the end of the agent's own reply came back as the owner's turn

Card t_20a11b02. Reported by Cheng, 17 Dec: "The feedback is there and end of the agent speech feedback into the talk".

## Result

The release gate `scripts/v131b_echo_tail_gate.mjs` failed 5 of 10 runs on main before the fix and passes 10 of 10
twice on this branch (with v131a and main `f1409639` merged). Two things got worse for the owner; see "What this costs".

## How it is measured

The real Agent Chat page on Ryzen in headless Chromium, with this checkout's voice files served into it. The mic is a
WAV fed to Chromium (speech at -26 dBFS), VAD and STT are real, speech synthesis is stubbed, chat POSTs are intercepted.
The reply is three sentences ending "Do you want me to start the next card now?".

## Before (main `91b29218`, no product change, exit 1)

| run | landed after playback end | STT heard | barged | in hold | similarity | posted as owner | reply cut at | verdict |
|---|---|---|---|---|---|---|---|---|
| tail +0.3 s | +442 ms | "Card now." | no | yes | 0.89 | no | no | pass |
| tail +0.8 s | +1057 ms | "Cardnell." | no | yes | 0.56 | no | no | pass |
| tail +1.5 s | +1850 ms | "Card now." | no | yes | 0.89 | no | no | pass |
| tail +2.2 s | +2544 ms | "For now." | no | no | 0.63 | **yes** "For now." | no | FAIL |
| tail +3.0 s | +3305 ms | "Cardill." | no | no | 0 (nothing in lookback) | **yes** "Cardill." | no | FAIL |
| tail -0.6 s (still playing) | -495 ms | "Card now." | yes | no | 0.89 | **yes** "Card now." | **+10007 ms** | FAIL |
| whole reply echoed | - | the reply | yes | no | 0.79 | no | **+2622 ms** | FAIL |
| first second echoed | - | "The mission is running on." | yes | no | 0.96 | no | **+393 ms** | FAIL |
| owner: "Wait, stop..." | - | "Wait, stop. check the F of it 0,1 machine first, please." | yes | no | 0.38 | yes (correct) | +1997 ms | pass |
| silence | - | - | - | - | - | no | no | pass |

## The paths

Line numbers are main `91b29218`.

- **(a) Tail after the hold.** At +2.2 s the capture is outside `HOLD_MS` (`voice-echo.mjs:16`, `:140`) and `isTtsEcho`
  never accepts a fragment under 10 characters (`MIN_FRAGMENT_LENGTH`, `:9`, `:98`), so "For now." posts. At +3.0 s the
  3000 ms lookback (`:12`, `:139`) is empty, so there is nothing to compare with. The playback end was recorded
  correctly; the tail audio itself arrived late.
- **(b) Barge-in capture.** `barged = true` skips the short-phrase hold (`voice-echo.mjs:140`), then the same
  10-character minimum lets "Card now." through at similarity 0.89.
- **(c) Audible ledger closing early:** not seen in any run.
- **Echo cut the reply** in 3 runs (+393, +2622, +10007 ms): the 250 ms loud counter at `voice.mjs:1031` called
  `bargeIn()` before any transcript existed.

## The fix

- `static/voice-echo.mjs`, `isShortTailEcho`: a one or two word capture (4+ letters) that is 0.6 similar to as many words
  from the reply's last three is dropped, within 4 s of playback or in a barge-in. The 0.6 threshold is unchanged.
- `static/voice.mjs`, `sendProbe` / `onProbeText`: loud sound over a sentence that is known to be playing cuts nothing
  by itself. 1.6 s of it goes to STT as an ordinary `utt`; more than two words that are not the reply cut at once,
  anything else is decided by the whole utterance's transcript. With no sentence known to be playing, the 250 ms cut
  is unchanged. No protocol or frame change, no server change.

## After (this branch, gate run twice, both exit 0)

| run | run 1: landed, heard | run 2: landed, heard | posted as owner | reply cut |
|---|---|---|---|---|
| tail +0.3 s | +560 ms "Carll." | +409 ms "Carll." | no / no | no / no |
| tail +0.8 s | +921 ms "Cardnell." | +885 ms "Car now." | no / no | no / no |
| tail +1.5 s | +1565 ms "Card now." | +1668 ms "Card now." | no / no | no / no |
| tail +2.2 s | +2345 ms "Card now." | +2247 ms "Card now." | no / no | no / no |
| tail +3.0 s | +2916 ms "Card now." | +3134 ms "Card now." | no / no | no / no |
| tail -0.6 s | -505 ms "Car now." | -562 ms "Card now." | no / no | no / no |
| whole reply echoed | the reply, in pieces and whole | the reply, in pieces and whole | no / no | no / no |
| first second echoed | "The mission is running." | "The mission is running on." | no / no | no / no |
| owner: "Wait, stop..." | owner's words | owner's words | **once / once** | **+4199 ms / +4350 ms** |
| silence | - | - | no / no | no / no |

`10 runs, 0 failed, 0 unmeasured -> exit 0` both times. STT does not mishear the same way every run: the exact strings
that posted on main ("For now.", "Cardill.") are pinned in `static/voice-echo.test.mjs` / `static/voice.test.mjs`.

## What this costs

1. **A real interruption cuts later.** The owner run cut at +4.2 s and +4.35 s, against +2.0 s on main, about 2.2 s more
   of the agent talking over the owner. An interruption of one or two words ("Stop.") does not cut from a probe at all;
   it waits for the utterance to end (2 s of silence since v131a) plus STT. That case is from the code, not a gate run.
2. **A short answer that repeats the reply's last words is dropped for 4 s.** Checked against the guard: after
   "Should I send it now or later?", "Later." at +3.0 s is dropped and at +4.5 s is posted. "Yes." and "Now." still post.
   By text alone this answer is the same as the echoed tail.

## Running the gate

```
node scripts/v131b_echo_tail_gate.mjs        # ~15 min, needs Ryzen's voice server and one free Talk slot
```

It is run by hand as the release gate; it is not wired into the automatic merge checks.
