# v1.3.2 te0: Talk echo harness re-run on main (a80675f4 merged)

Card t_62565e3c. Diagnosis only: no product file changed. Raw logs are in `docs/v1.3.2/te0/` (harness `echo_e2e.mjs`, `runset.sh`, `wsprobe.mjs`, wavs from `k60/mkwav.py`, no secret or personal data).
Status in one line: **the card's pass criterion is NOT met and NOT failed: only 3 of the 8 planned runs wrote a result file (-50, -38, realistic-stop), all with 0 chat POSTs. The real interruption (must be exactly 1 POST) and the no-echo control (must be 0) never finished, and neither did -26, -14 and tail. A pass is NOT PROVEN, and no run showed a chat POST from an echo.**

Scoreboard against the card's pass criterion (0 POSTs in every echo run, 1 in the real interruption, 0 in the control):

| Run | Needed | Result file | POSTs seen | Status |
|---|---|---|---|---|
| -50 dBFS (Run A) | 0 | yes | 0 | 0 seen, weak (echo 3.2 s ahead of the speech) |
| -38 dBFS (Run B) | 0 | yes | 0 | 0 seen |
| -26 dBFS | 0 | no | n/a | not run to the end |
| -14 dBFS | 0 | no | n/a | not run to the end |
| realistic-stop `cut_-26_0` (Run C) | 0 | yes | 0 | 0 seen, echo lined up with the speech |
| tail `tail_-26` | 0 | no | n/a | not run to the end |
| real interruption `owner` | exactly 1 | no | n/a | **not run to the end** |
| no-echo control `none` | 0 | no | n/a | **not run to the end** |

## 1. Question

Commit a80675f4 (t_2f5f01b7, "Talk reply echoed back as the owner's message") was merged with its end-to-end numbers taken only from the K63 branch run. On `main` (HEAD 9d5faf9f contains a80675f4, verified with `git merge-base --is-ancestor`), with the headless-Chromium harness serving main's own `voice.mjs` + `voice-echo.mjs` (log line `routed branch file voice.mjs 46340` / `voice-echo.mjs 7394`):

- does the spoken reply, played back into the mic at -50 / -38 / -26 / -14 dBFS, realistic-stop and tail, ever turn into a chat POST? Pass = 0 POSTs in every echo run;
- does a real interruption still post exactly 1; does the no-echo control post 0?

## Evidence

Box: Ryzen, load average (1 minute) 6 to 27 during all attempts (from `runset*.log` lines, e.g. `=== main -26_250 11:03:51 load24.52,14.87,12.76`). Headless Chromium only, never the owner's Edge. After every run `wsprobe.mjs quick` gave the voice slot back: every probe printed `<- {"t":"ready","stt":true,"tts":false,...}` then `close 1000 "" clean=true`. No probe was killed, no slot leaked.

### Runs that finished (result file written)

**Run A: -50 dBFS, delay 0, lead 150 s.** Stamp: 11:29:58 start, `rc=0 225502ms wrote .../run_-50_0.json` (runset line in `main/attempt5-lead150-partial/runset4.log`). Files `main/log_-50_0.txt`, `main/run_-50_0.json`.
- `posts: []` in the result file: **0 chat POSTs**.
- Page lines: `198480ms tone at page ms 194111`, `198490ms schedule {"ok":true,"wait":1814,"echoAt":197111,...}`, `200359ms page synth.speak {"text":"The mission is running on two machines."}`, `202060ms page vad.realstart {}`, `202785ms page synth.cancel {"playing":null,"queued":2}`, `202789ms ws -> {"t":"interrupt"}`, `218507ms ws -> {"t":"utt",...,"bytes":290864}`, then `220873ms ui error|No sound from the microphone. Check the input device.`
- No `{"t":"text"...}` frame came back from the server before the run closed (`224219ms ws -> {"t":"bye"}`), so we do not know what words the echo would have become.
- Odd: the echo started at page ms 197111 but the reply began speaking at 200359, 3.2 s later. The echo hit the mic before the page started speaking.

**Run B: -38 dBFS, delay 150 ms, lead 45 s.** Stamp: ad-hoc run, result written 10:53 (no runset line). Files `main/log_-38_150.txt`, `main/run_-38_150.json`.
- `posts: []`: **0 chat POSTs.**
- The echo did reach speech-to-text, four times, and each time no POST followed. Server text frames:
  - `83588ms <- {"t":"text","id":"utt_1","text":"The is running on two machines.","lang":"en","ms":912}`
  - `84916ms <- ... "utt_2","text":"Last step finished at 35."`
  - `90092ms <- ... "utt_3","text":"A report saved."`
  - `98251ms <- ... "utt_4","text":"The running on two machines. Last step finished a 315. A report saved in the share folder. Do you want you to start the next card now."`
- No `synth.cancel` and no `{"t":"interrupt"}` while the reply was speaking (`78921ms synth.start` ... `88444ms synth.end`): the echo did not cut the reply off at -38.
- Again the echo (echoAt 76260) was ahead of the speech (`78912ms synth.speak`) by 2.65 s.

**Run C: realistic-stop `cut_-26_0` (-26 dBFS, 1 s of echo, delay 0, lead 75 s, local detector files).** Stamp: `=== main cut_-26_0 12:17:42 load8.83,10.15,11.53`, then `rc=0 256492ms wrote .../te0/main/run_cut_-26_0.json` (`main/runset6.log`). Files `main/log_cut_-26_0.txt`, `main/run_cut_-26_0.json`.
- `posts: []` in the result file: **0 chat POSTs.**
- The echo lined up with the speech this time: `117077ms schedule {"ok":true,"wait":2951,"echoAt":117626,"gum":24196,"toneT":114626}` and `speakAt` 117641.9 (16 ms after `echoAt`). Run A and B were 2.7 to 3.2 s apart.
- The page heard the echo as speech: `121200ms page vad.start {}`, `121721ms page vad.realstart {}`, `125243ms page vad.end {"ms":2848}`, two utterance frames sent (`124031ms ws -> {"t":"utt","id":"utt_1"...}`, `125493ms ws -> {"t":"utt","id":"utt_2"...}`), and the UI showed `125509ms ui thinking|Thinking`.
- The reply was NOT cut off: no `{"t":"interrupt"}` frame was sent, and the only `synth.cancel` lines are at `252763ms ... "queued":0` after `252385ms ws CLOSED` (session closed by idle: `"code":1001,"reason":"idle"`).
- Server text: `128586ms ws <- {"t":"text","id":"utt_1","text":"This.","lang":"en","ms":3136}` and `251816ms ws <- {"t":"text","id":"utt_2","text":"The mission is running.","lang":"en","ms":901}`. The second is a piece of the reply itself, the exact thing the echo guard is for, and no POST followed. **But it arrived 0.57 s before `252385ms ws CLOSED`**, so the run cannot tell "the echo guard dropped it" from "the session closed before the page could post".
- Speech-to-text was very slow on the loaded box: `utt_2` sent at 125493 ms, text back at 251816 ms (126 s). The third reply sentence stayed "speaking" 124 s (`127278ms synth.start` ... `251817ms synth.end`, against 9.5 s for the whole three-sentence reply in Run B, `78921ms synth.start` to `88444ms synth.end`); why is NOT PROVEN (I did not look into the page's speech engine).

### Attempts that did NOT finish (all in `docs/v1.3.2/te0/`, stamps from the runset logs)

| Attempt (folder, start) | What the log says |
|---|---|
| `attempt1-loaded-box` 10:25 | `-50`: `rc=124`, Node crashed; `-38`: `NO READY in 120 s`; `-26`: `schedule {"ok":false,"wait":-15954...}` (echo time already past) |
| `main/attempt2-partial` ~10:5x | `-26`: `NO READY in 120 s`; `-14`: Node crash; `-50`: `ws.close ... "reason":"idle"` after 203 s |
| `main/attempt3-lead45-loaded` 11:01 to 11:17 | `-50`, `-26`, `-14`, `cut`, `tail`, `owner`: `rc=1 ... name: 'TimeoutError'` (the Talk button click timed out, load up to 27); `none`: `schedule {"ok":false,"why":"no tone"}` after 246 s |
| `main/attempt4-ready120-vadslow` 11:20 | `-50`, `-26`: `NO READY in 120 s` (VAD load alone took 75 s to 190 s in other runs) |
| `main/attempt5-lead150-partial` 11:29 to 11:50 | `-50` = Run A; `-26`, `-14`, `none`: `schedule {"ok":false,"why":"no tone"}`; `cut`, `tail`: `ReferenceError: toneT is not defined` at `echo_e2e.mjs:155:23` (an older, not kept, version of the file; see "Harness bug" below); `owner`: `TimeoutError` |
| `main/` set 11:53 to 12:00 (lead 90) | `-26`: `rc=4 390072ms BROWSER DISCONNECTED`, `no tone`; `-14`: `no tone` after 497 s |
| `main/runset6.log` 12:09 to 12:26 (lead 75, detector files from disk) | `-26_250` 12:11: `rc=4 267544ms BROWSER DISCONNECTED` (`tone` empty, `no tone`). `-14_0` 12:15:35: `rc=4 120651ms BROWSER DISCONNECTED`, log `main/log_-14_0.txt`: `32013ms using default audio context`, then `116522ms started micVAD` (the page sat 84 s between "initializing micVAD" and "started micVAD"), `119758ms ws <- ready`, `120040ms tone at page ms 113378`, `120067ms schedule {"ok":false,"wait":-1699}` = the echo time was already past. `cut_-26_0` 12:17:42 = Run C (finished). `tail_-26` 12:22:07: `main/log_tail_-26.txt` ends `231327ms ws CLOSED ... "reason":"idle"`, `232536ms PAGE CLOSE`, then `page.evaluate: Target page, context or browser has been closed at .../echo_e2e.mjs:170:22`: the harness was still waiting for the marker tone (no `tone at page ms` line ever printed, so the tone was never heard in 200 s) when the page's idle timeout closed the voice session and the page. |
| `owner`, `none` in the 12:09 set | no log file in the folder: the set did not reach them (`runset6.log` stops at the `tail_-26` header line, 12:22:07). |

So -26, -14, `tail`, real interruption (`owner`) and the no-echo control (`none`) have **no result file**. Realistic-stop (`cut`) has one (Run C).

## Verdict

| Symptom | Verdict |
|---|---|
| Echo at -50 dBFS posts nothing | **NOT PROVEN (0 POSTs seen, but weak).** `posts: []` in Run A, but the server never returned text, and the echo was 3.2 s ahead of the speech, so the run does not test what the card wants. Would prove it: a run where the echo lines up with the speech and the STT text comes back. |
| Echo at -38 dBFS posts nothing | **0 POSTs in one run (Run B), cause of "no post" NOT PROVEN.** Evidence: `posts: []` while STT returned the reply's own words four times. That the filter in `voice-echo.mjs` is what dropped them is a guess: no page log line says "dropped as echo". Would prove it: a debug event from the echo guard, or a run with the guard disabled that does post. |
| Realistic-stop (`cut_-26_0`, -26 dBFS) posts nothing | **0 POSTs in one run (Run C), cause of "no post" NOT PROVEN.** `posts: []`; the echo was heard (`vad.realstart`, two `utt` frames) and STT returned `"This."` and `"The mission is running."`. The second text arrived 0.57 s before the session closed, so a dropped-as-echo cause is a guess (see Run C). Would prove it: a run with a long enough tail after the text frame, plus a debug event from the echo guard. |
| Echo at -26 (full echo), -14 dBFS, tail | **NOT PROVEN: no run finished.** `-26_250` and `-14_0` missed the marker tone (`no tone`, `wait -1699`); `tail_-26` never heard the tone and the page closed under the harness (`echo_e2e.mjs:170`). Box and harness failed, not a product symptom. |
| Real interruption posts exactly 1 | **NOT PROVEN: no run finished.** This is the half of the pass criterion that most needs a run. |
| No-echo control posts 0 | **NOT PROVEN: no run finished.** |
| Reply cut off by its own echo | **Seen once (Run A), NOT seen in Runs B and C (-38 and the lined-up -26 cut); not proven as a bug.** Run A: `synth.cancel {"queued":2}` + `ws -> interrupt` at 202785 ms, 1.5 s after `vad.realstart`, and the two waiting sentences were thrown away, at -50 dBFS (quieter than Run B, which did not cancel at -38). The echo arrived before the speech, so the page may have seen it as the owner. Would prove it: repeat -50 with the echo lined up. |
| "No sound from the microphone" hint during a run | Appears in all three finished runs (`ui error|No sound...` 98392 ms in B, 220873 ms in A, 117155 ms in C). `voice.mjs:40-43,641-647` shows it fires after 8 s with mic level under 0.005. The harness mic file is silent between the sentences and after the echo, so this is probably a harness effect, not a product bug. **NOT PROVEN.** |

No run with a chat POST was seen (3 finished runs, 0 POSTs each). That is not a pass: the pass needs all echo runs, the real interruption (1 POST) and the control (0 POSTs), and 5 of the 8 never completed.

**Cause of the failure to complete: PROVEN as the box and the harness, not the product.**
- Load average 7 to 27 (runset lines).
- Voice detector load took 29 s (Run B: `33582ms Loading VAD` to `62948ms finished loading VAD`), 75 s (`main/log_-14_0.txt`: `37527ms` to `113114ms`) and 148 s (Run A: `41802ms` to `189609ms`).
- The fake mic file plays from browser launch, so a slow page misses the marker tone: `schedule {"ok":false,"why":"no tone"}` or `"wait":-15954`.
- Harness: the marker-tone wait is fragile. In `-14_0` the page needed 84 s to start its microphone detector (`32013ms` to `116522ms`), so the tone came before ready and the echo time was past (`wait -1699`). In `tail_-26` the tone was never heard in 200 s and the page's own idle timeout closed the session first.
- Harness bug claim from the first version of this file, CORRECTED: attempt 5 logged `ReferenceError: toneT is not defined at echo_e2e.mjs:155:23` for `cut` and `tail`. In the committed `echo_e2e.mjs` line 155 is the `page.goto` line and `let toneT = null` is declared at line 168, used at 169-173. The error came from an older version of the file that was edited while runs were going and was not kept, so the bug is NOT reproducible on the committed file and its cause is NOT PROVEN. Evidence it is gone: `cut_-26_0` ran on the committed file at 12:17 and wrote a result (Run C).

## Cards

No product fix card: the evidence has no run that posted an echo, so a fix card would be a guess (owner rule 14 Dec).

Cards the evidence does support:

1. **te0b: make the echo harness finish on a loaded box, then run the 8-run set.**
   - owns: `docs/v1.3.2/te0/echo_e2e.mjs`, `docs/v1.3.2/te0/runset.sh`, findings file.
   - Work: make the marker-tone wait robust (do not assume the tone comes after ready: `-14_0` missed it by 1.7 s after an 84 s detector start, `tail_-26` never heard it); keep serving the voice detector files from disk with `LOCAL_VAD_ASSETS` (the 11 MB wasm took up to 190 s over the tailnet); start the fake mic only after the page says ready, or start the marker tone from the page instead of from browser launch; end the run cleanly if the page closes the session early instead of throwing at `echo_e2e.mjs:170`; add a tail of at least 10 s after the last text frame so a late text can be told from a closed session; run only when the 1-minute load is under 4. Then run the full set, with `owner` (exactly 1 POST) and `none` (0) first, since they are the missing half.
   - Test that fails on main: `runset.sh` for `tail_-26` exits with `page.evaluate: Target page, context or browser has been closed at echo_e2e.mjs:170:22` and no result file today (`main/log_tail_-26.txt`); and for `-14_0` ends `schedule {"ok":false,"wait":-1699}` with no result file (`main/log_-14_0.txt`). Both must write a result file. No gate: this is not a repeat product bug.
2. **te0c (only if te0b shows a POST or a cut-off reply):** a product card on `voice.mjs` / `voice-echo.mjs`, with a test that fails on main and the failing run's POST text. As this is a repeat bug (item 10 was merged once already), it also needs a gate: the 8-run set as a release check on Ryzen. Not opened now: nothing failed yet.
3. **te0d (to decide after te0b):** the -50 dBFS cut-off in Run A (`synth.cancel` at 202785 ms), only if it repeats with the echo lined up with the speech.

## What is verified and what is a guess

- VERIFIED (log or file line quoted above): a80675f4 is in HEAD; main's `voice.mjs` and `voice-echo.mjs` were the files served; Run A, Run B and Run C each have `posts: []` (Run C: the echo lined up with the speech, `vad.realstart` and two `utt` frames, 0 POSTs, reply not cut); in Run B the server returned the reply's own words four times and nothing was posted; Run A cancelled two queued sentences at 202785 ms; 5 of 8 runs have no result file and why (log lines); probes released the slot every time.
- GUESS (not proven): that `voice-echo.mjs` is what dropped the echo text in Run B; that Run C's missing POST for `"The mission is running."` is the echo guard and not the session closing 0.57 s later; that the cut-off in Run A is a product problem and not the 3.2 s echo-ahead; that the "No sound" hint is a harness effect.
- NOT DONE: -26 (full echo), -14, tail, real interruption (`owner`), no-echo control (`none`). The 12:09 set never started `owner` and `none`.

Note: the `chat` field in the two result files was replaced with a "redacted" line, because it held the page's own chat text (not evidence for this card).

### Addendum (12:09 to 12:26): the sixth set, as it ended
`main/runset6.log` (lead 75 s, `LOCAL_VAD_ASSETS` on): `-26_250` and `-14_0` ended `rc=4 BROWSER DISCONNECTED` with no result (tone missed), `cut_-26_0` finished (Run C), `tail_-26` died at `echo_e2e.mjs:170` (see the attempts table). `owner` and `none` were not reached. The detector files from disk cut ready time to 28 to 120 s (`28619ms ws <- ready` in Run C, `119758ms` in `-14_0`), so they help, but on a box at load 8 to 11 the microphone detector start can still stall for 84 s, and the harness has no answer to that (card te0b).
